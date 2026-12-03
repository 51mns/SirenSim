import './style.css';
import { AudioEngine } from './audio/engine';
import { DriveScene } from './render/scene';
import { TopDownScene } from './render/topdown';
import { generateCourse, type Course } from './sim/course';
import { Run, type RunLog } from './sim/run';
import { randomSeed } from './sim/rng';
import { computePath, transmissionLoss } from './sim/acoustics';
import { noiseLevels, totalNoise } from './sim/noise';
import { referencePanel, stopReferencePreview } from './ui/reference';
import * as A from './sim/assumptions';
import { DEFAULT_SETTINGS, ACOUSTIC_PRESETS, DIRECTION_LABEL, normalizeSettings, type Settings } from './sim/types';
import { drawGraph, drawMap, eventSummary, explain } from './ui/results';
import { toCsv } from './ui/export';

const app = document.getElementById('app')!;

/** 予期しないエラーを画面に出す（スマホでもコンソールを開かずに原因がわかるように） */
function showError(err: unknown) {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(err);
  if (document.getElementById('fatal')) return;
  const ov = document.createElement('div');
  ov.id = 'fatal'; ov.className = 'overlay'; ov.style.position = 'fixed'; ov.style.zIndex = '60';
  ov.innerHTML = '<div>エラーが起きました。<br><small></small><br></div>';
  ov.querySelector('small')!.textContent = msg;
  const b = document.createElement('button'); b.className = 'btn'; b.textContent = '設定に戻る';
  b.onclick = () => { ov.remove(); showSettings(); };
  ov.firstElementChild!.append(b);
  document.body.append(ov);
}
window.addEventListener('error', (e) => showError(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => showError(e.reason));
let engine: AudioEngine | null = null;
// 0dB で「90dB SPL = 振幅1」。車内の普通の音はリミッターに当たらない。v2 から基準を変えたのでキーも変更
const savedVolume = Number(localStorage.getItem('sirensim.volume.v3') ?? '-6');
let volumeDb = Number.isFinite(savedVolume) ? Math.max(-24,Math.min(18,savedVolume)) : -6;
let settings: Settings = loadSettings();
let lastLog: RunLog | null = null;
let lastCourse: Course | null = null;
let compareLog: RunLog | null = null;

// ---------- 設定 ----------
function loadSettings(): Settings {
  let st: Settings = { ...DEFAULT_SETTINGS, seed: randomSeed() };
  try { st = normalizeSettings(JSON.parse(localStorage.getItem('sirensim.settings') ?? '{}'), st); } catch { /* 無視 */ }
  const overrides: Record<string, unknown> = {};
  const q = new URLSearchParams(location.search);
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = q.get(k); if (v === null) continue;
    const d = DEFAULT_SETTINGS[k];
    if (typeof d === 'boolean') { if (v === '0' || v === '1') overrides[k] = v === '1'; }
    else if (typeof d === 'number') { if (v.trim()) overrides[k] = Number(v); }
    else overrides[k] = k === 'lanesMode' && (v === '1' || v === '2') ? Number(v) : v;
  }
  return normalizeSettings(overrides, st);
}
function saveSettings() { localStorage.setItem('sirensim.settings', JSON.stringify(settings)); }
function settingsUrl() {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(settings)) q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  return `${location.origin}${location.pathname}?${q}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (html) e.innerHTML = html;
  return e;
}
function toast(msg: string) {
  const t = el('div', { class: 'toast' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2200);
}

function seg<T extends string | number | boolean>(opts: [T, string][], get: () => T, set: (v: T) => void) {
  const box = el('div', { class: 'seg' });
  const render = () => box.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', opts[i][0] === get()));
  for (const [v, label] of opts) {
    const b = el('button', { type: 'button' }, label);
    b.onclick = () => { set(v); render(); saveSettings(); };
    box.append(b);
  }
  render(); return box;
}
function select<T extends string | number>(opts: [T, string][], get: () => T, set: (v: T) => void) {
  const s = el('select');
  opts.forEach(([v, label], i) => { const o = el('option', { value: String(i) }, label); if (v === get()) o.selected = true; s.append(o); });
  s.onchange = () => { set(opts[Number(s.value)][0]); saveSettings(); };
  return s;
}
function slider(min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit: string) {
  const wrap = el('span', { class: 'ctl' });
  const r = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) }) as HTMLInputElement;
  r.value = String(get());
  const v = el('span', { class: 'val' }, `${get()} ${unit}`);
  r.oninput = () => { set(Number(r.value)); v.textContent = `${r.value} ${unit}`; saveSettings(); };
  wrap.append(r, v); return wrap;
}
function row(label: string, ctl: HTMLElement) {
  const r = el('div', { class: 'row' }); r.append(el('label', {}, label));
  const c = ctl.classList.contains('ctl') ? ctl : (() => { const w = el('span', { class: 'ctl' }); w.append(ctl); return w; })();
  r.append(c); return r;
}

function acousticControls(st:Settings, onPreset:()=>void, compact=false) {
  const box=el('div');
  const rowSlider=(label:string,key:'sirenLevelDb'|'drivingNoiseDb'|'insulationDb'|'insulationSlope',lo:number,hi:number,unit:string)=>{
    const ctl=slider(lo,hi,1,()=>st[key],v=>{st[key]=v;refresh();},unit);box.append(row(label,ctl));
  };
  const info=el('p',{class:'note'});
  const refresh=()=>{
    const car=A.CAR_MODELS.find(c=>c.id===st.carId)??A.CAR_MODELS[1];
    const n=totalNoise(noiseLevels(st.ownSpeedKmh,0,car,st));
    const ca={car,window:st.window,insulationDb:st.insulationDb,insulationSlope:st.insulationSlope};
    info.textContent='モデルの車内騒音 '+n.toFixed(1)+' dB(A)（巡航時）／正面からの遮音 770Hz '+transmissionLoss(770,0,ca).toFixed(1)+'・960Hz '+transmissionLoss(960,0,ca).toFixed(1)+' dB。';
  };
  const presets=el('div',{class:'actions'});
  for(const [key,label] of [['standard','新初期値'],['legacy','旧条件'],['quiet','静かな車内']] as const){
    const b=el('button',{class:'btn small',type:'button'},label);b.onclick=()=>{Object.assign(st,ACOUSTIC_PRESETS[key]);onPreset();};presets.append(b);
  }
  if(!compact)box.append(presets);
  rowSlider('サイレン音圧（20m）','sirenLevelDb',90,110,'dB SPL');
  rowSlider('走行騒音の補正','drivingNoiseDb',-20,10,'dB');
  rowSlider('遮音の補正（1kHz）','insulationDb',-15,10,'dB');
  rowSlider('遮音の周波数傾斜','insulationSlope',0,12,'dB/oct');
  box.append(row('音色',seg([['modulated','新・トレモロ'],['classic','旧合成音']],()=>st.toneStyle,v=>{st.toneStyle=v;refresh();})));
  box.append(info);refresh();
  if(!compact)box.append(el('p',{class:'note'},'音圧・補正値は仮定の比較条件です。新初期値は100dB・走行騒音−5dB、旧条件は90dB・補正なし。音楽・エアコン・雨のレベルは走行騒音補正の対象外。車内騒音値は各車種の測定値ではありません。'));
  // Controls for speed/car/window live elsewhere; refresh when any setting changes.
  box.addEventListener('pointerenter',refresh);box.addEventListener('focusin',refresh);
  return box;
}
function showSettings() {
  stopVolumeTest(); stopReferencePreview(); stopLoop();
  app.innerHTML = '';
  const page = el('div', { class: 'page start' });
  page.append(el('h1', {}, '救急車サイレン聴取シミュレーター'));
  page.append(el('p', { class: 'lead' },
    'まっすぐ走る車の中で、救急車のサイレンに気づいたら右のスライダーを上に引き上げてブレーキ。<b>ヘッドホンかイヤホンで聴いてください。</b>'));

  // 最初に選ぶのは車種と窓だけ
  const main = el('div', { class: 'card quick' });
  main.append(row('車種', select(A.CAR_MODELS.map((c) => [c.id, c.label] as [string, string]), () => settings.carId, (v) => (settings.carId = v))));
  main.append(row('運転席の窓', seg([['closed', '全閉'], ['half', '半開'], ['open', '全開']], () => settings.window, (v) => (settings.window = v))));
  main.append(el('p',{class:'note'},'音響初期値：サイレン '+settings.sirenLevelDb+' dB／走行騒音補正 '+settings.drivingNoiseDb+' dB。詳細設定から旧条件に戻せます。'));
  page.append(main);

  const go = el('button', { class: 'btn primary big', type: 'button' }, '走行開始');
  go.onclick = () => {go.setAttribute('disabled','');startDrive(null).catch(err=>{go.removeAttribute('disabled');showError(err);});};
  page.append(go);

  // それ以外は詳細設定にまとめる（閉じた状態）
  const more = el('details', { class: 'more' });
  const changed = changedAdvanced();
  more.append(el('summary', {}, changed.length ? `詳細設定（変更中: ${changed.join('・')}）` : '詳細設定'));
  const g = el('div', { class: 'grid' });
  const c1 = el('div', { class: 'card' }); c1.append(el('h2', {}, '車内'));
  c1.append(row('自車速度', slider(20, 60, 5, () => settings.ownSpeedKmh, (v) => (settings.ownSpeedKmh = v), 'km/h')));
  c1.append(row('音楽', seg([['off', 'OFF'], ['low', '小'], ['mid', '中'], ['high', '大']], () => settings.music, (v) => (settings.music = v))));
  c1.append(row('エアコン', seg([['off', 'OFF'], ['low', '弱'], ['mid', '中'], ['high', '強']], () => settings.ac, (v) => (settings.ac = v))));
  c1.append(row('路面', seg([['normal', '一般'], ['rough', '粗い'], ['wet', '濡れ']], () => settings.surface, (v) => (settings.surface = v))));
  c1.append(row('天候', seg([[false, '晴れ'], [true, '雨']], () => settings.rain, (v) => (settings.rain = v))));

  const c2 = el('div', { class: 'card' }); c2.append(el('h2', {}, '道路と救急車'));
  c2.append(row('救急車速度', slider(20, 80, 5, () => settings.ambulanceSpeedKmh, (v) => (settings.ambulanceSpeedKmh = v), 'km/h')));
  c2.append(row('救急車の接近方向', select([['random', 'ランダム（4方向を均等に）'], ['oncoming', '対向車線'], ['right', '右方向'], ['left', '左方向'], ['behind', '後方']],
    () => settings.direction, (v) => (settings.direction = v))));
  c2.append(row('周辺環境', select([['mixed', '走行中に変化'], ['none', '建物なし'], ['residential', '住宅街'], ['city', 'ビル街']],
    () => settings.envMode, (v) => (settings.envMode = v))));
  c2.append(row('車線', select([['mixed', '走行中に変化'], [1, '片側1車線'], [2, '片側2車線']] as [Settings['lanesMode'], string][],
    () => settings.lanesMode, (v) => (settings.lanesMode = v))));
  c2.append(row('交差点の数', seg([[5, '5'], [8, '8'], [12, '12']], () => settings.intersections, (v) => (settings.intersections = v))));
  c2.append(row('救急車が来ない交差点も混ぜる', seg([[true, 'はい'], [false, '時間が重ならない範囲で毎回']], () => settings.mixEmpty, (v) => (settings.mixEmpty = v))));
  c2.append(row('遭遇タイミング', seg([[false, '固定（通常）'], [true, '位置に追従（比較用）']], () => settings.alignEvents, (v) => (settings.alignEvents = v))));

  const c3 = el('div', { class: 'card' }); c3.append(el('h2', {}, '音量と再現'));
  const vol = slider(-24, 18, 1, () => volumeDb, (v) => { volumeDb = v; localStorage.setItem('sirensim.volume.v3', String(v)); engine?.setVolumeDb(v); }, 'dB');
  c3.append(row('再生音量', vol));
  let testDistance=60, testMode:'both'|'siren'|'noise'='both';
  c3.append(row('試聴する距離',select([[20,'20m'],[60,'60m'],[100,'100m']],()=>testDistance,v=>{testDistance=v;})));
  c3.append(row('試聴する音',seg([['both','両方'],['siren','サイレンのみ'],['noise','騒音のみ']],()=>testMode,v=>{testMode=v;})));
  const test = el('button', { class: 'btn small', type: 'button' }, '音量テスト（4秒）');
  const testInfo=el('p',{class:'note'});
  test.onclick = () => {volumeTest(testDistance,testMode,testInfo).catch(showError);};
  c3.append(row('',test),testInfo);
  c3.append(el('p', { class: 'note' }, '圧縮がない範囲では音の比を保ちます。端末音量は低めから調整してください。圧縮表示はデジタル信号の目安で、耳元の音圧や安全性を保証しません。'));
  const seedIn = el('input', { type: 'number', value: String(settings.seed) }) as HTMLInputElement;
  seedIn.onchange = () => { settings.seed = normalizeSettings({seed:Number(seedIn.value)},settings).seed; seedIn.value = String(settings.seed); saveSettings(); };
  const dice = el('button', { class: 'btn small', type: 'button' }, '別の道');
  dice.onclick = () => { settings.seed = randomSeed(); seedIn.value = String(settings.seed); saveSettings(); };
  const sw = el('span', { class: 'ctl' }); sw.append(seedIn, dice);
  c3.append(row('道の番号（シード）', sw));
  c3.append(el('p', { class: 'note' }, '同じ設定と番号なら同じ道になります。固定モードでは救急車の時刻も同じです。音量テストで、車内の音が普段の運転と同じくらいに聞こえるよう合わせると比較しやすくなります。'));
  const copy = el('button', { class: 'btn small', type: 'button' }, '設定をURLでコピー');
  copy.onclick = async () => { try { await navigator.clipboard.writeText(settingsUrl()); toast('この設定のURLをコピーしました'); } catch { prompt('URL', settingsUrl()); } };
  c3.append(row('', copy));
  const reset = el('button', { class: 'btn small', type: 'button' }, '詳細設定を元に戻す');
  reset.onclick = () => { settings = { ...DEFAULT_SETTINGS, seed: settings.seed, carId: settings.carId, window: settings.window }; saveSettings(); showSettings(); };
  c3.append(row('', reset));

  const c4=el('div',{class:'card'});c4.append(el('h2',{},'音響モデル（比較用）'),acousticControls(settings,()=>{saveSettings();showSettings();const d=app.querySelector('details.more') as HTMLDetailsElement|null;if(d)d.open=true;}));
  c4.append(referencePanel(stopVolumeTest));
  g.append(c1, c2, c4, c3);
  more.append(g);
  more.append(assumptionsBlock());
  page.append(more);
  page.append(el('p', { class: 'note' },
    'サイレン音はプログラムで合成しています（ピー 960Hz／ポー 770Hz）。物理モデルの多くは仮定値で、実測データで置き換えられるようにしています。'
    + ' <a href="https://github.com/51mns/SirenSim">ソースコード（GitHub）</a>'));
  app.append(page);
}

/** 既定値から変えている詳細設定（スタート画面で隠れていても気づけるように） */
function changedAdvanced(): string[] {
  const d = DEFAULT_SETTINGS, st = settings, out: string[] = [];
  const lv: Record<string, string> = { off: 'OFF', low: '小', mid: '中', high: '大' };
  if (st.ownSpeedKmh !== d.ownSpeedKmh) out.push(`自車${st.ownSpeedKmh}km/h`);
  if (st.ambulanceSpeedKmh !== d.ambulanceSpeedKmh) out.push(`救急車${st.ambulanceSpeedKmh}km/h`);
  if (st.direction !== d.direction) out.push(`方向: ${DIRECTION_LABEL[st.direction as keyof typeof DIRECTION_LABEL]}のみ`);
  if (st.envMode !== d.envMode) out.push({ none: '建物なし', residential: '住宅街', city: 'ビル街' }[st.envMode as string] ?? '');
  if (st.lanesMode !== d.lanesMode) out.push(`片側${st.lanesMode}車線`);
  if (st.music !== d.music) out.push(`音楽${lv[st.music]}`);
  if (st.ac !== d.ac) out.push(`エアコン${lv[st.ac]}`);
  if (st.surface !== d.surface) out.push({ rough: '粗い路面', wet: '濡れた路面', normal: '' }[st.surface]);
  if (st.rain !== d.rain) out.push('雨');
  if (st.intersections !== d.intersections) out.push(`交差点${st.intersections}`);
  if (st.mixEmpty !== d.mixEmpty) out.push('空交差点の混合なし');
  if (st.alignEvents) out.push('遭遇位置追従');
  if(st.sirenLevelDb!==d.sirenLevelDb)out.push('サイレン'+st.sirenLevelDb+'dB');
  if(st.drivingNoiseDb!==d.drivingNoiseDb)out.push('走行騒音'+st.drivingNoiseDb+'dB');
  if(st.insulationDb!==d.insulationDb||st.insulationSlope!==d.insulationSlope)out.push('遮音変更');
  if(st.toneStyle!==d.toneStyle)out.push('旧音色');
  return out.filter(Boolean);
}

function assumptionsBlock() {
  const d = el('details');
  d.append(el('summary', {}, '使っている数値（仮定値と参考値）'));
  const t = el('table', { class: 'assump' });
  const add = (name: string, p: A.Param<unknown>) => {
    const tr = el('tr');
    tr.append(el('td', {}, name), el('td', {}, Array.isArray(p.value) ? p.value.join(', ') : String(p.value)),
      el('td', {}, `<span class="tag ${p.source}">${p.source === 'assumed' ? '仮定' : '参考'}</span> ${p.note}`));
    t.append(tr);
  };
  for (const [group, obj] of Object.entries({ サイレン: A.SIREN, 回折: A.DIFFRACTION, 聴取者: A.LISTENER, 車内騒音: A.NOISE, 聴覚: A.HEARING, 走行: A.DRIVING, 救急車: A.AMBULANCE }))
    for (const [k, v] of Object.entries(obj)) if (v && typeof v === 'object' && 'source' in v) add(`${group}: ${k}`, v as A.Param<unknown>);
  add('空気吸収', A.AIR_ABSORPTION_1K);
  add('窓: 開けたときの遮音の低下', A.WINDOW.openRef);
  add('窓: 開けたときの騒音の増加', A.WINDOW.openNoiseRef);
  add('窓: 反対側の追加減衰', A.WINDOW.farSidePenalty);
  add('地面: アスファルトの流れ抵抗', A.GROUND.flowResistivity);
  for (const [k, v] of Object.entries(A.FACADE)) add(`外壁: ${k}`, v);
  add('車体の遮音（文献値）', A.CAR_TL_REFERENCE);
  const tr = el('tr'); tr.append(el('td', {}, '車種ごとの遮音・騒音'), el('td', {}, A.CAR_MODELS.map((c) => `${c.label} ${c.tl1k}dB`).join(' / ')),
    el('td', {}, '<span class="tag reference">参考</span> 一般乗用車の30dB@1kHzと周波数特性は文献値。<span class="tag assumed">仮定</span> 車種ごとの±1〜2dBの差')); t.append(tr);
  d.append(t); return d;
}

// ---------- 音量テスト ----------
let engineStarting:Promise<void>|null=null;
async function ensureEngine(st = settings) {
  if (!engine) engine = new AudioEngine();
  if(engineStarting)await engineStarting;
  engineStarting=engine.start(st.surface);
  try{await engineStarting;}finally{engineStarting=null;}
  engine.setToneStyle(st.toneStyle);
  engine.setVolumeDb(volumeDb);
  return engine;
}
let volumeTestTimer: ReturnType<typeof setInterval> | null = null;
function stopVolumeTest() { if (volumeTestTimer !== null) { clearInterval(volumeTestTimer); volumeTestTimer = null; engine?.silence(); } }
let previewGeneration=0;
async function volumeTest(distance:number,mode:'both'|'siren'|'noise',info:HTMLElement) {
  stopVolumeTest();stopReferencePreview();
  const generation=++previewGeneration, st={...settings};
  const eng=await ensureEngine(st);
  if(generation!==previewGeneration||!info.isConnected)return;
  eng.silence();
  const run=new Run(generateCourse(st),st,eng.fractions);
  const n=run.noise();
  if(mode!=='siren'){eng.updateNoise(n,st.surface,run.car.cylinders,st.music!=='off');eng.setMotorSpeed(st.ownSpeedKmh);}
  // The distance is measured from the front speakers to the listener in plan view.
  const path=computePath({x:run.listener.x,y:distance+A.SIREN.speakerForwardOffset.value,hx:0,hy:-1},
    run.listener,[],run.carAcoustics,st.sirenLevelDb);
  const stamp=performance.now();
  const description='正面・見通しあり '+distance+'m：計算上の車内サイレン '+path.inHigh.toFixed(1)+' / '+path.inLow.toFixed(1)+' dB SPL、車内騒音 '+totalNoise(n).toFixed(1)+' dB(A)。';
  info.textContent=description;
  if(mode!=='noise')eng.updateSiren(path,.1);
  volumeTestTimer=setInterval(()=>{
    const elapsed=(performance.now()-stamp)/1000;
    if(elapsed>=4||document.hidden||!info.isConnected){stopVolumeTest();return;}
    if(mode!=='noise')eng.updateSiren(path,.1,elapsed);
    const m=eng.measurePlayback(960);
    info.textContent=description+' 再生信号の圧縮 '+m.limiterReduction.toFixed(1)+' dB（耳元の実測値ではありません）。';
  },100);
}

// ---------- 走行 ----------
let raf = 0;
function stopLoop() { cancelAnimationFrame(raf); raf = 0; }

async function startDrive(replayOf: RunLog | null, replaySettings?: Settings) {
  stopVolumeTest();stopReferencePreview();++previewGeneration;
  const st = {...(replaySettings ?? settings)};
  const eng = await ensureEngine(st);
  const course = replayOf && lastCourse ? lastCourse : generateCourse(st);
  const run = new Run(course, st, eng.fractions, replayOf);
  app.innerHTML = '';
  const root = el('div', { id: 'drive' });
  const canvas = el('canvas', { id: 'view' });
  root.append(canvas, el('div', { class: 'dash' }));
  const hud = el('div', { class: 'hud' }, `<div class="speed"><span id="spd">0</span><small>km/h</small></div>
    <div class="gear"><b>D</b>自動直進</div><div class="sub" id="sub"></div>`);
  const brake = el('div', { class: 'brake' }, `<div class="lbl">ブレーキ</div><div class="track"><div class="fill"></div><div class="knob"></div></div>
    <div class="lbl" id="bpct">0%</div>`);
  const quit = el('button', { class: 'quit', type: 'button' }, '中止');
  const top = el('div', { class: 'topbar' });
  top.style.left = '80px';
  if (replayOf) top.append(el('span', { class: 'pill' }, '同じ走行を別の条件で再生中（ブレーキは記録どおり）'));
  root.append(hud, brake, quit, top);
  const rotate = el('div', { class: 'overlay rotate' }, 'スマートフォンは横向きにすると見やすくなります');
  rotate.onclick = () => rotate.remove();
  root.append(rotate);
  app.append(root);

  let scene: DriveScene | TopDownScene;
  try { scene = new DriveScene(canvas, course); }
  catch (err) {
    console.warn('WebGL が使えないため2D表示にします', err);
    const c2 = el('canvas', { id: 'view' }); canvas.replaceWith(c2);
    scene = new TopDownScene(c2, course);
  }
  const onResize = () => scene.resize();
  window.addEventListener('resize', onResize);

  // ブレーキ入力（縦スライド。下が0%、上に上げるほど強い。指を離すと解除）
  const track = brake.querySelector('.track') as HTMLElement;
  const fill = brake.querySelector('.fill') as HTMLElement;
  const knob = brake.querySelector('.knob') as HTMLElement;
  let brakeIn = 0, pointer: number | null = null, keyHeld = false;
  const fromY = (cy: number) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (r.bottom - cy) / r.height)); };
  track.addEventListener('pointerdown', (ev) => { if (replayOf) return; pointer = ev.pointerId; track.setPointerCapture(ev.pointerId); brakeIn = fromY(ev.clientY); ev.preventDefault(); });
  track.addEventListener('pointermove', (ev) => { if (ev.pointerId === pointer) brakeIn = fromY(ev.clientY); });
  const release = (ev: PointerEvent) => { if (ev.pointerId === pointer) { pointer = null; brakeIn = 0; } };
  track.addEventListener('pointerup', release); track.addEventListener('pointercancel', release); track.addEventListener('lostpointercapture', release);
  const kd = (ev: KeyboardEvent) => { if (ev.code === 'Space' || ev.code === 'ArrowDown' || ev.code === 'ArrowUp') { keyHeld = true; ev.preventDefault(); } };
  const ku = (ev: KeyboardEvent) => { if (ev.code === 'Space' || ev.code === 'ArrowDown' || ev.code === 'ArrowUp') { keyHeld = false; if (pointer === null) brakeIn = 0; } };
  window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);

  const spd = hud.querySelector('#spd')!, sub = hud.querySelector('#sub')!, bpct = brake.querySelector('#bpct')!;
  let last = performance.now();
  let paused = false;
  const step = 1/60; let accumulator = 0;
  let fr = run.current(), lastMeasurement = -1;
  const audioDiagnostics: unknown[] = [], timingGaps: {t:number;wallSeconds:number;reason:string}[] = [];
  const resetInput = () => { pointer = null; keyHeld = false; brakeIn = 0; };
  window.addEventListener('blur', resetInput);
  let squash = 0; // リミッターが効いている時間 [s]
  const cleanup = () => {
    stopLoop(); window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', resetInput);
    document.removeEventListener('visibilitychange', onVis);
    scene.dispose(); eng.silence();
  };
  const pauseRun = (reason: string, wallSeconds = 0) => {
    if (!paused) {
      timingGaps.push({t:run.t, wallSeconds, reason});
      paused = true; resetInput(); accumulator = 0; stopLoop(); eng.silence();
      const ov = el('div', { class: 'overlay' }, '一時停止中（計測に中断を記録しました）<br>');
      const b = el('button', { class: 'btn', type: 'button' }, '再開'); ov.append(b); root.append(ov);
      b.onclick = async () => { await eng.resume(); ov.remove(); paused = false; last = performance.now(); raf = requestAnimationFrame(loop); };
    }
  };
  const onVis = () => { if (document.hidden) pauseRun('background'); };
  document.addEventListener('visibilitychange', onVis);
  quit.onclick = () => { cleanup(); showSettings(); };

  const loop = (now: number) => {
    try { frame(now); } catch (err) { cleanup(); showError(err); }
  };
  const frame = (now: number) => {
    const dt = Math.max(0, (now - last) / 1000); last = Math.max(last, now);
    if (dt > 0.25) { pauseRun('slow frame',dt); return; }
    accumulator += dt;
    while (accumulator + 1e-9 >= step && !run.finished) {
      if (keyHeld) brakeIn = Math.min(1, brakeIn + step * 1.6);
      fr = run.step(step, brakeIn); accumulator -= step;
    }
    if (run.t - lastMeasurement >= 0.2) {
      audioDiagnostics.push({ t:run.t, modeledSiren:fr.siren, modeledNoise:fr.noiseTotal, modeledSnr:fr.snr, ...eng.measurePlayback(fr.frequency) }); lastMeasurement = run.t;
    }
    // 音
    const n = run.noise();
    eng.updateNoise(n, st.surface, run.car.cylinders, st.music !== 'off');
    eng.setMotorSpeed(fr.v * 3.6);
    if (fr.path) eng.updateSiren(fr.path, dt, fr.sirenElapsed); else eng.sirenStop();
    // 画面
    scene.render(run.ownX, fr.y, fr.amb, fr.t);
    const b = replayOf ? fr.brake : brakeIn;
    fill.style.height = `${b * 100}%`; knob.style.top = `${(1 - b) * 100}%`;
    bpct.textContent = `${Math.round(b * 100)}%`;
    spd.textContent = String(Math.round(fr.v * 3.6));
    const decel = Math.max(0, -fr.accel);
    const dist = decel > 0.05 ? (fr.v * fr.v) / (2 * decel) : null;
    squash = eng.limiterReduction < -1 ? Math.min(squash + dt, 3) : Math.max(squash - dt * 0.5, 0);
    sub.textContent = `減速度 ${decel.toFixed(2)} m/s²` + (dist !== null ? `・制動距離 ${dist.toFixed(1)} m` : '')
      + (squash > 0.5 ? '・音量が大きすぎて圧縮中（再生音量を下げると正しい比になります）' : '');
    if (run.finished) {
      const log = run.log();
      log.audioDiagnostics = audioDiagnostics;
      log.metadata = structuredClone({ modelVersion:'acoustic-profiles-v3', buildSha:(import.meta as ImportMeta & {env?:Record<string,string>}).env?.VITE_BUILD_SHA ?? 'unknown', sampleRate:eng.ctx.sampleRate, volumeDb, timingGaps, fixedStepSeconds:step, calibration:eng.calibration,
        assumptions:{siren:A.SIREN,ground:A.GROUND,facade:A.FACADE,diffraction:A.DIFFRACTION,listener:A.LISTENER,window:A.WINDOW,cars:A.CAR_MODELS,noise:A.NOISE,hearing:A.HEARING,driving:A.DRIVING,ambulance:A.AMBULANCE}, course:{...course,intersections:course.intersections.map(i=>({...i,event:i.event?{...i.event,table:{...i.event.table,s:Array.from(i.event.table.s)}}:null}))}, bandFractions:run.fractions, audioLevelUnits:'relative digital RMS before master (not physical SPL)' });
      cleanup();
      if (replayOf) { compareLog = log; showResults(lastLog!, course, compareLog); }
      else { lastLog = log; lastCourse = course; compareLog = null; showResults(log, course, null); }
      return;
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}

// ---------- 結果 ----------
function showResults(log: RunLog, course: Course, compare: RunLog | null) {
  app.innerHTML = '';
  const page = el('div', { class: 'page' });
  const st = log.settings;
  const car = A.CAR_MODELS.find((c) => c.id === st.carId)!;
  page.append(el('h1', {}, '走行結果'));
  const winLabel = { closed: '全閉', half: '半開', open: '全開' }[st.window];
  page.append(el('p', { class: 'lead' }, `${car.label}・${st.ownSpeedKmh} km/h・窓${winLabel}・音楽${{ off: 'OFF', low: '小', mid: '中', high: '大' }[st.music]}`
    + `・サイレン ${st.sirenLevelDb} dB・走行騒音補正 ${st.drivingNoiseDb} dB・遮音補正 ${st.insulationDb} dB・${st.toneStyle==='classic'?'旧音色':'新音色'}・道の番号 ${st.seed}。救急車が来たのは ${log.events.length} か所、救急車が鳴っていないときのブレーキは ${log.falseBrakes} 回でした（理由は判定していません）。`));
  if (compare) {
    const cs = compare.settings; const cc = A.CAR_MODELS.find((c) => c.id === cs.carId)!;
    page.append(el('p', { class: 'note' }, `色付きの点線は同じ走行を「${cc.label}・窓${{ closed: '全閉', half: '半開', open: '全開' }[cs.window]}・音楽${{ off: 'OFF', low: '小', mid: '中', high: '大' }[cs.music]}・エアコン${{ off: 'OFF', low: '弱', mid: '中', high: '強' }[cs.ac]}・音圧 ${cs.sirenLevelDb} dB・走行騒音補正 ${cs.drivingNoiseDb} dB・遮音補正 ${cs.insulationDb} dB・${cs.toneStyle==='classic'?'旧音色':'新音色'}」で聞いたときのサイレンと検知目安です。`));
  }
  if (log.events.length === 0) page.append(el('p', {}, '途中で中止したため、救急車の記録がありません。'));

  const tabs = el('div', { class: 'tabs' });
  const body = el('div');
  page.append(tabs, body);
  let current = 0;
  const renderEvent = () => {
    tabs.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === current));
    const e = log.events[current];
    body.innerHTML = '';
    const card = el('div', { class: 'card' });
    const sm = el('div', { class: 'summary' });
    for (const r of eventSummary(e)) { const d = el('div', { class: r.tone ?? '' }); d.append(el('div', { class: 'k' }, r.label), el('div', { class: 'v' }, r.value)); sm.append(d); }
    card.append(sm, el('p', { class: 'explain' }, explain(log, e)));
    const charts = el('div', { class: 'charts' });
    const left = el('div'); const right = el('div');
    const map = el('canvas', { class: 'chart' }); const graph = el('canvas', { class: 'chart' });
    left.append(el('h2', {}, '俯瞰マップ（音の通り道）'), map,
      el('div', { class: 'legend' }, '<span><i style="background:var(--path-direct)"></i>直接音</span><span><i style="background:var(--path-diffracted)"></i>建物の角を回り込む音</span><span><i style="background:var(--path-reflected)"></i>壁で反射する音</span><span><i style="background:var(--path-blocked)"></i>建物に遮られた直線</span><span><i style="background:var(--own)"></i>自車</span><span><i style="background:var(--siren)"></i>救急車</span>'));
    const scrub = el('div', { class: 'scrub' });
    const play = el('button', { class: 'btn small', type: 'button' }, '▶ 再生');
    const range = el('input', { type: 'range', min: String(e.tStart), max: String(Math.min(e.tEnd, log.frames[log.frames.length - 1].t)), step: '0.05' }) as HTMLInputElement;
    range.value = String(e.tBrake ?? e.tDetect ?? e.tCenter);
    scrub.append(play, range); left.append(scrub);
    right.append(el('h2', {}, '耳元の音の大きさ'), graph,
      el('div', { class: 'legend' }, `<span><i style="background:var(--siren)"></i>サイレン（車内・耳元）</span><span><i style="background:var(--muted)"></i>同じ周波数帯の車内騒音</span><span>点線(灰): 聞こえ始めの目安</span>${compare ? '<span><i style="background:var(--accent2)"></i>別条件のサイレンと検知目安</span>' : ''}`));
    charts.append(left, right); card.append(charts); body.append(card);
    const redraw = () => drawMap(map, course, log, e, Number(range.value));
    range.oninput = redraw;
    let playing = 0;
    play.onclick = () => {
      if (playing) { cancelAnimationFrame(playing); playing = 0; play.textContent = '▶ 再生'; return; }
      if (Number(range.value) >= Number(range.max) - 0.1) range.value = range.min;
      play.textContent = '❚❚ 停止'; let lt = performance.now();
      const tick = (now: number) => {
        const v = Number(range.value) + (now - lt) / 1000; lt = now;
        range.value = String(v); redraw();
        if (v >= Number(range.max)) { playing = 0; play.textContent = '▶ 再生'; return; }
        playing = requestAnimationFrame(tick);
      };
      playing = requestAnimationFrame(tick);
    };
    requestAnimationFrame(() => { redraw(); drawGraph(graph, log, e, compare); });
    window.onresize = () => { redraw(); drawGraph(graph, log, e, compare); };
  };
  log.events.forEach((e, i) => {
    const b = el('button', { type: 'button' }, `${i + 1}. ${DIRECTION_LABEL[e.dir]}`);
    b.onclick = () => { current = i; renderEvent(); };
    tabs.append(b);
  });
  if (log.events.length) renderEvent();

  // 操作
  const act = el('div', { class: 'actions' });
  const again = el('button', { class: 'btn primary', type: 'button' }, '同じ道でもう一度走る');
  again.onclick = () => { settings = { ...st }; saveSettings(); startDrive(null); };
  const listen = el('button', { class: 'btn', type: 'button' }, '同じ走行を別の条件で聴く');
  listen.onclick = () => compareDialog(log);
  const newRoad = el('button', { class: 'btn', type: 'button' }, '新しい道で走る');
  newRoad.onclick = () => { settings = { ...st, seed: randomSeed() }; saveSettings(); startDrive(null); };
  const back = el('button', { class: 'btn', type: 'button' }, '設定に戻る');
  back.onclick = () => showSettings();
  const csv = el('button', { class: 'btn', type: 'button' }, 'CSVで保存');
  csv.onclick = () => download(`sirensim-${st.seed}.csv`, toCsv(log), 'text/csv');
  const json = el('button', { class: 'btn', type: 'button' }, 'JSONで保存');
  json.onclick = () => download(`sirensim-${st.seed}.json`, JSON.stringify({ ...log, compare:compare ?? undefined }, null, 2), 'application/json');
  act.append(again, listen, newRoad, back, csv, json);
  page.append(act);
  if (log.audioDiagnostics?.length) page.append(el('p', {class:'note'}, `再生信号の左右別・帯域別測定 ${log.audioDiagnostics.length} 件をJSONに保存できます（デジタル相対値、耳元の実測ではありません）。`));
  if ((log.metadata?.timingGaps as unknown[] | undefined)?.length) page.append(el('p',{class:'note'},'走行中に中断があったため、反応時間の厳密な比較からは除外してください。'));
  page.append(el('p', { class: 'note' },
    '「検知候補（推定）」は、実際に到達すると推定した音の帯域で仮の閾値を0.2秒継続した時刻です。人間の認識や実際の耳元音圧を保証しません。'
    + 'ブレーキ操作の時刻もサイレンを認識した時刻と一致するとは限らず、救急車の進路によって必要な対応は変わるため、停止位置だけで安全かどうかは判断できません。'));
  app.append(page);
}

function compareDialog(log: RunLog) {
  const st: Settings = { ...log.settings };
  const ov = el('div', { class: 'overlay' });
  ov.style.position = 'fixed'; ov.style.zIndex = '40';
  const card = el('div', { class: 'card' }); card.style.color = 'var(--text)'; card.style.textAlign = 'left'; card.style.maxWidth = '520px'; card.style.width = '100%';
  card.append(el('h2', {}, '同じ走行を別の条件で聴く'));
  card.style.maxHeight='90dvh';card.style.overflowY='auto';
  card.append(el('p', { class: 'note' }, '車の動きとブレーキは今の走行のまま固定し、車内・サイレンの条件を変えて再生します。'));
  card.append(row('車種', select(A.CAR_MODELS.map((c) => [c.id, c.label] as [string, string]), () => st.carId, (v) => (st.carId = v))));
  card.append(row('運転席の窓', seg([['closed', '全閉'], ['half', '半開'], ['open', '全開']], () => st.window, (v) => (st.window = v))));
  card.append(row('音楽', seg([['off', 'OFF'], ['low', '小'], ['mid', '中'], ['high', '大']], () => st.music, (v) => (st.music = v))));
  card.append(row('エアコン', seg([['off', 'OFF'], ['low', '弱'], ['mid', '中'], ['high', '強']], () => st.ac, (v) => (st.ac = v))));
  const extra=el('details');extra.append(el('summary',{},'音圧・騒音・遮音・音色'),acousticControls(st,()=>{},true));card.append(extra);
  const act = el('div', { class: 'actions' });
  const go = el('button', { class: 'btn primary', type: 'button' }, '再生する');
  go.onclick = () => { ov.remove(); startDrive(log, st); };
  const cancel = el('button', { class: 'btn', type: 'button' }, 'やめる');
  cancel.onclick = () => ov.remove();
  act.append(go, cancel); card.append(act); ov.append(card); document.body.append(ov);
  // seg() が保存するのは settings なので、ここでは保存しないよう戻す
  saveSettings();
}

function download(name: string, text: string, type: string) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}

showSettings();
