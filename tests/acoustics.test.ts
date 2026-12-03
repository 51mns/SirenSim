import { radiationGain, diffractionLoss, computePath, segmentThroughRect, airAbsorption, transmissionLoss, openFieldLevel } from '../src/sim/acoustics';
import { faddeeva, sphericalQ, delanyBazley, div, c as cplx, abs as cabs } from '../src/sim/ground';
import { CAR_MODELS } from '../src/sim/assumptions';
import { generateCourse, ambulancePose } from '../src/sim/course';
import { DEFAULT_SETTINGS, ACOUSTIC_PRESETS, normalizeSettings } from '../src/sim/types';
import { Run } from '../src/sim/run';
import { DEFAULT_FRACTIONS, bandNoise, noiseLevels, totalNoise } from '../src/sim/noise';
import { makeNoise, analyze, profileAt } from '../src/sim/spectra';

import { toneProfile, synthesizeSiren, clipStats, matchedPreview } from '../src/sim/sirenTone';
import { receivedTone, dopplerFrequency, estimateHearing, sustainedDetection } from '../src/sim/hearing';

let failed = 0;
const ok = (cond: boolean, msg: string) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };

// 1. 干渉: 2つのスピーカー（30cm間隔）が打ち消し合う角度
const src = { x: 0, y: 0, hx: 0, hy: 1 };
function nullAngle(f: number) {
  let best = 0, bestG = Infinity;
  for (let a = 5; a <= 85; a += 0.1) {
    const r = a * Math.PI / 180, R = 100;
    // スピーカー前面中心から見た方向（スピーカーは y=2.3 にある）
    const g = radiationGain(src, { x: -Math.sin(r) * R, y: 2.3 + Math.cos(r) * R }, 0.5, f);
    if (g < bestG) { bestG = g; best = a; }
  }
  return { best, bestG };
}
const n960 = nullAngle(960), n770 = nullAngle(770);
ok(Math.abs(n960.best - 36.6) < 0.8, `960Hz の打ち消し角 ${n960.best.toFixed(1)}°（理論値 約36〜37°）`);
ok(Math.abs(n770.best - 47.9) < 0.8, `770Hz の打ち消し角 ${n770.best.toFixed(1)}°（理論値 約47〜48°）`);
const nullDb = 20 * Math.log10(n960.bestG);
ok(nullDb < -14 && nullDb > -26, `打ち消し角での谷の深さ ${nullDb.toFixed(1)} dB（建物がない道。車体の散乱などで完全には消えない）`);

// 2. 正面20m・マイク高さ1.5mで90dB（地面反射込み。法令の測り方に合わせる）
const car = CAR_MODELS[1];
for (const f of [960, 770]) {
  const L = openFieldLevel(src, { x: 0, y: 2.3 + 20 }, 1.5, f);
  ok(Math.abs(L - 90) < 0.05, `${f}Hz: 正面20m・高さ1.5mの音圧 ${L.toFixed(2)} dB（基準 90dB）`);
}
// 2b. 地面がなければ、距離が2倍で -6.02dB と空気吸収の差だけ下がる
for (const d of [10, 20, 40, 80]) {
  const a = openFieldLevel(src, { x: 0, y: 2.3 + d }, 1.2, 960, false), b = openFieldLevel(src, { x: 0, y: 2.3 + 2 * d }, 1.2, 960, false);
  const ra = Math.hypot(d, 0.7), rb = Math.hypot(2 * d, 0.7);
  const expect = -20 * Math.log10(rb / ra) - (airAbsorption(960, rb) - airAbsorption(960, ra));
  ok(Math.abs((b - a) - expect) < 0.05, `地面なし ${d}m→${2 * d}m: ${(b - a).toFixed(2)} dB（期待 ${expect.toFixed(2)}）`);
}
// 2c. 地面反射: Faddeeva 関数の精度、アスファルトのアドミタンス、運転席の高さでの効果
{
  const w = faddeeva({ re: 1, im: 0 });
  ok(Math.abs(w.re - Math.exp(-1)) < 1e-4 && Math.abs(w.im - 0.607158) < 1e-4, `W(1) = ${w.re.toFixed(5)} + ${w.im.toFixed(5)}i（理論値 0.36788 + 0.60716i）`);
  const w3 = faddeeva({ re: 3, im: 0 });
  ok(Math.abs(w3.im - 0.201157) < 1e-4, `W(3) の虚部 ${w3.im.toFixed(5)}（理論値 0.20116）`);
  const beta = cabs(div(cplx(1), delanyBazley(1000, 20000)));
  ok(beta > 0.005 && beta < 0.01, `アスファルトの規準化アドミタンス |β| = ${beta.toFixed(4)}（実測 約0.007）`);
  const k = 2 * Math.PI * 960 / 343;
  const qNear = cabs(sphericalQ(k, 10, 0.17, div(cplx(1), delanyBazley(960, 20000))));
  ok(qNear > 0.9 && qNear < 1.05, `近距離では地面はほぼ完全に反射 |Q| = ${qNear.toFixed(3)}`);
  for (const d of [20, 40, 80, 160]) {
    const g = openFieldLevel(src, { x: 0, y: 2.3 + d }, 1.2, 960), f0 = openFieldLevel(src, { x: 0, y: 2.3 + d }, 1.2, 960, false);
    ok(g - f0 > -1 && g - f0 < 3, `${d}m・耳の高さ: 地面ありとなしの差 ${(g - f0).toFixed(1)} dB`);
  }
}
const p20 = computePath(src, { x: 0, y: 2.3 + 20, hx: 0, hy: -1 }, [], { car, window: 'closed' });
ok(Math.abs(p20.outHigh - openFieldLevel(src, { x: 0, y: 2.3 + 20 }, 1.2, 960)) < 0.01, `経路計算と開けた場所の式が一致 (${p20.outHigh.toFixed(2)} dB)`);

// 3. 回折減衰は N=0 の前後で連続
ok(Math.abs(diffractionLoss(-1e-4) - diffractionLoss(1e-4)) < 0.1, `N=0 付近で連続 (${diffractionLoss(-1e-4).toFixed(2)} / ${diffractionLoss(1e-4).toFixed(2)})`);
ok(diffractionLoss(-0.25) === 0 && diffractionLoss(1) > 12 && diffractionLoss(1) < 15, `N=1 で約13dB (${diffractionLoss(1).toFixed(1)})`);

// 4. 建物の陰に入ると減衰し、角の付近で連続的に変わる
const bld = [{ x0: 5, x1: 25, y0: 5, y1: 25, h: 30, roof: 0, kind: 'office' as const, ridge: 'x' as const }];
ok(segmentThroughRect({ x: 0, y: 0 }, { x: 30, y: 30 }, bld[0]) > 0, '対角線は建物を通る');
let prev: number | null = null, maxJump = 0;
for (let x = -10; x <= 60; x += 0.25) {
  const amb = { x, y: 30, hx: -1, hy: 0 };
  const pr = computePath(amb, { x: 0, y: 0, hx: 0, hy: 1 }, bld, { car, window: 'closed' });
  if (prev !== null) maxJump = Math.max(maxJump, Math.abs(pr.outHigh - prev));
  prev = pr.outHigh;
}
ok(maxJump < 2.5, `救急車が建物の陰を横切るとき、0.25mごとの音圧変化の最大 ${maxJump.toFixed(2)} dB`);
const shadow = computePath({ x: 50, y: 30, hx: -1, hy: 0 }, { x: 0, y: 0, hx: 0, hy: 1 }, bld, { car, window: 'closed' });
ok(shadow.kind !== 'direct' && shadow.occlusionDb > 8, `陰の中では ${shadow.kind}、減衰 ${shadow.occlusionDb.toFixed(1)} dB`);

// 5. 窓を開けると車内のサイレンが大きくなる
const closed = computePath(src, { x: 3, y: 40, hx: 0, hy: 1 }, [], { car, window: 'closed' });
const open = computePath(src, { x: 3, y: 40, hx: 0, hy: 1 }, [], { car, window: 'open' });
ok(open.inHigh - closed.inHigh >= 5 && open.inHigh - closed.inHigh <= 15, `窓全開で車内のサイレンが ${(open.inHigh - closed.inHigh).toFixed(1)} dB 大きい（文献: 5〜15dB）`);
// 5b. 建物の壁の反射: ビルに挟まれた道では、打ち消し角でも壁の反射で音が埋まる
{
  const walls = [] as typeof bld;
  for (let y = -200; y < 200; y += 14) {
    walls.push({ x0: 16, x1: 28, y0: y, y1: y + 12, h: 15, roof: 0, kind: 'office', ridge: 'x' });
    walls.push({ x0: -28, x1: -16, y0: y, y1: y + 12, h: 15, roof: 0, kind: 'office', ridge: 'x' });
  }
  // 幅32mの大通り。救急車から見て 36.6°（960Hzの打ち消し角）の方向に自車がいる
  const ang = 36.6 * Math.PI / 180, R = 40;
  const amb = { x: 11, y: 2.3 + R * Math.cos(ang), hx: 0, hy: -1 };
  const lst = { x: 11 - R * Math.sin(ang), y: 0, hx: 0, hy: 1 };
  const openP = computePath(amb, lst, [], { car, window: 'closed' });
  const canP = computePath(amb, lst, walls, { car, window: 'closed' });
  ok(canP.reflections.length >= 2, `ビルに挟まれた道で反射経路 ${canP.reflections.length} 本`);
  ok(canP.outHigh - openP.outHigh > 3, `打ち消し角: 開けた道 ${openP.outHigh.toFixed(1)} dB → ビルの谷間 ${canP.outHigh.toFixed(1)} dB（反射で埋まる）`);
  // 反射の強さは鏡像の距離と壁の反射率どおり
  const r0 = canP.reflections[0];
  ok(r0.outHigh < openFieldLevel(amb, { x: lst.x, y: lst.y }, 1.2, 960) + 10, `いちばん強い反射 ${r0.outHigh.toFixed(1)} dB（直接音より極端に強くならない）`);
  // 救急車が壁沿いに動いても、反射込みの音圧が急に跳ねない
  let maxStep = 0, prev = NaN;
  for (let y = 20; y < 120; y += 0.25) {
    const p = computePath({ x: 5, y, hx: 0, hy: -1 }, { x: -5, y: 0, hx: 0, hy: 1 }, walls, { car, window: 'closed' });
    if (!isNaN(prev)) maxStep = Math.max(maxStep, Math.abs(p.outHigh - prev));
    prev = p.outHigh;
  }
  ok(maxStep < 1.5, `救急車が0.25m動くごとの音圧変化の最大 ${maxStep.toFixed(2)} dB（反射の出入りで跳ねない）`);
}

// 6. コースは同じシードで同じになる
const c1 = generateCourse(DEFAULT_SETTINGS), c2 = generateCourse(DEFAULT_SETTINGS);
ok(JSON.stringify(c1.buildings) === JSON.stringify(c2.buildings) && c1.intersections.length === DEFAULT_SETTINGS.intersections, '同じシードで同じコース');
ok(c1.intersections.some((i) => i.event), `救急車イベントあり (${c1.intersections.filter((i) => i.event).map((i) => i.event!.dir).join(', ')})`);

// 6b. 交差点の間隔・交差道路の車線数・救急車の方向・建物の寸法
{
  const gaps: number[] = []; const lanes = new Set<number>(); const dirCount: Record<string, number> = {};
  let maxSameInCourse = 0, overlap = 0, badHouse = 0, badOffice = 0, nb = 0;
  for (let sd = 1; sd <= 200; sd++) {
    const c = generateCourse({ ...DEFAULT_SETTINGS, seed: sd });
    for (let k = 1; k < c.intersections.length; k++) gaps.push(c.intersections[k].y - c.intersections[k - 1].y);
    c.intersections.forEach((i) => lanes.add(i.lanes));
    const seen: Record<string, number> = {};
    for (const i of c.intersections) if (i.event) { dirCount[i.event.dir] = (dirCount[i.event.dir] ?? 0) + 1; seen[i.event.dir] = (seen[i.event.dir] ?? 0) + 1; }
    const evs = Object.values(seen).reduce((a, b) => a + b, 0);
    if (evs <= 4) maxSameInCourse = Math.max(maxSameInCourse, ...Object.values(seen));
    const bs = c.buildings; nb += bs.length;
    for (let a = 0; a < bs.length; a++) {
      const b = bs[a];
      if (b.kind === 'house' && (b.h + b.roof < 7 || b.h + b.roof > 9.1)) badHouse++;
      if (b.kind === 'office' && (b.h < 10 || b.h > 41)) badOffice++;
      for (let k = a + 1; k < bs.length; k++) { const o = bs[k]; if (o.x0 < b.x1 - 0.01 && o.x1 > b.x0 + 0.01 && o.y0 < b.y1 - 0.01 && o.y1 > b.y0 + 0.01) overlap++; }
    }
  }
  ok(Math.min(...gaps) >= 100 && Math.max(...gaps) <= 200, `交差点の間隔 ${Math.min(...gaps).toFixed(0)}〜${Math.max(...gaps).toFixed(0)} m`);
  ok(lanes.has(1) && lanes.has(2), '交差道路も片側1車線と2車線がある');
  const v = Object.values(dirCount); const tot = v.reduce((a, b) => a + b, 0);
  ok(v.length === 4 && Math.max(...v) / tot < 0.3 && Math.min(...v) / tot > 0.2, `救急車の方向の割合 ${JSON.stringify(dirCount)}`);
  ok(maxSameInCourse <= 1, '1コースで4回までは同じ方向が重ならない');
  ok(overlap === 0 && badHouse === 0 && badOffice === 0, `建物 ${nb} 棟: 重なり ${overlap}、住宅の高さ外れ ${badHouse}、ビルの高さ外れ ${badOffice}`);
}

// 7. ブレーキを踏まずに最後まで走れる
const run = new Run(c1, DEFAULT_SETTINGS, DEFAULT_FRACTIONS);
let frames = 0;
while (!run.finished && frames < 100000) { run.step(1 / 60, 0); frames++; }
const log = run.log();
ok(run.finished && log.frames.length > 100, `走行完了 ${run.t.toFixed(1)} 秒, フレーム ${log.frames.length}`);
for (const e of log.events) console.log('    ', e.dir, 'detect', e.tDetect?.toFixed(1), 'center', e.tCenter.toFixed(1), 'margin', e.stopMargin?.toFixed(1), 'contact', e.contact);
const sr = 44100; const road = makeNoise('road', sr, 2);
console.log('     band fraction road', road.bandFractionDb.toFixed(1), 'wind', makeNoise('wind', sr, 2).bandFractionDb.toFixed(1),
  'ac', makeNoise('ac', sr, 2).bandFractionDb.toFixed(1), 'rain', makeNoise('rain', sr, 2).bandFractionDb.toFixed(1));

// 8. 車の遮音と車内騒音が一般的な範囲にある
for (const c of CAR_MODELS) {
  const tl = transmissionLoss(960, Math.PI / 2, { car: c, window: 'closed' });
  ok(tl >= 20 && tl <= 35, `${c.label} 窓全閉の遮音 ${tl.toFixed(1)} dB（20〜35dB）`);
}
{
  const sedan = CAR_MODELS.find((c) => c.id === 'sedan')!;
  const st = { ...DEFAULT_SETTINGS, ...ACOUSTIC_PRESETS.legacy, window: 'closed' as const, music: 'off' as const, ac: 'off' as const, surface: 'normal' as const, rain: false };
  for (const v of [40, 60]) {
    const t = totalNoise(noiseLevels(v, 0, sedan, st));
    ok(t >= 58 && t <= 68, `一般乗用車 ${v}km/h の車内騒音 ${t.toFixed(1)} dB(A)（58〜68）`);
  }
  const op = totalNoise(noiseLevels(40, 0, sedan, { ...st, window: 'open' })) - totalNoise(noiseLevels(40, 0, sedan, st));
  ok(op >= 6 && op <= 10, `40km/hで窓を開けると車内騒音が +${op.toFixed(1)} dB（文献: 市街地で +8 dB）`);
}
// 9. 周波数分析の確認: 帯域中心(865Hz)の純音は A特性でほぼ0dB、臨界帯域にほぼ全部入る
{
  const sr = 44100, n = 1 << 16, sine = new Float32Array(n);
  for (let i = 0; i < n; i++) sine[i] = Math.SQRT2 * Math.sin(2 * Math.PI * 865 * i / sr);
  const a = analyze(sine, sr);
  ok(Math.abs(a.rmsDb) < 0.1 && Math.abs(a.aRelDb) < 0.5 && Math.abs(a.bandRelDb) < 1, `865Hz 正弦波: RMS ${a.rmsDb.toFixed(2)}、A特性 ${a.aRelDb.toFixed(2)}、帯域 ${a.bandRelDb.toFixed(2)} dB`);
  const rd = makeNoise('road', sr, 3);
  ok(rd.bandFractionDb > -18 && rd.bandFractionDb < -12, `ロードノイズの帯域比 ${rd.bandFractionDb.toFixed(1)} dB（-18〜-12）`);
  ok(Math.abs(rd.bandFractionDb - DEFAULT_FRACTIONS.road) < 1, `既定値 ${DEFAULT_FRACTIONS.road} と測定値が一致`);
}

// 10. Regression: independent auditory filters and actual emitted tone / propagation.
{
  const sr = 44100, n = 1 << 14;
  for (const f of [770,960]) {
    const tone = Float32Array.from({length:n},(_,i)=>Math.SQRT2*Math.sin(2*Math.PI*f*i/sr));
    const an = analyze(tone,sr);
    ok(profileAt(an.bands,f)-profileAt(an.bands,f===770?960:770)>15, `masking at ${f} Hz is frequency-specific`);
  }
  ok(receivedTone(0.9,343)===null && receivedTone(1.1,343)==='high' && receivedTone(1.8,343)==='low','propagation and alternating tone');
  ok(dopplerFrequency(960,90,100,1)>960 && dopplerFrequency(770,110,100,1)<770,'Doppler follows approach and retreat');
  ok(sustainedDetection([{t:0,snr:0},{t:.03,snr:0},{t:.06,snr:-10}],-4,.2)===null,'isolated threshold crossing does not count');
  ok(sustainedDetection(Array.from({length:8},(_,i)=>({t:i/30,snr:0})),-4,.2)!==null,'continuous evidence counts');
  const ev=CAR_MODELS.find(c=>c.id==='ev')!;
  const n0=noiseLevels(0,0,ev,DEFAULT_SETTINGS);
  ok(Number.isFinite(bandNoise(n0,DEFAULT_FRACTIONS,960)),'quiet cabin has finite hearing floor');
  const h=estimateHearing(p20,0,n0,DEFAULT_FRACTIONS);
  ok(h.siren===-Infinity && h.snr===-Infinity,'no modeled siren before arrival');
  const hl=estimateHearing(p20,.8,n0,DEFAULT_FRACTIONS);
  ok(hl.high===-Infinity && Number.isFinite(hl.low),'inactive high tone cannot cause detection');
  const evNoise=noiseLevels((960-200)/30,0,ev,DEFAULT_SETTINGS);
  ok(bandNoise({...evNoise,road:-200,wind:-200},DEFAULT_FRACTIONS,960)>bandNoise({...evNoise,road:-200,wind:-200},DEFAULT_FRACTIONS,770)+10,'motor tone masks corresponding band');
  ok(Math.abs(canRenderEnergy(p20)-p20.inHigh)<1e-8,'renderer main plus strongest energy equals model');
}
function canRenderEnergy(p: ReturnType<typeof computePath>) {
  return 10*Math.log10(10**(p.renderMainInHigh/10)+(p.reflections[0]?10**(p.reflections[0].inHigh/10):0));
}
// 11. Invalid URL/storage values are rejected; zero speed is not allowed.
{
  const s=normalizeSettings({ownSpeedKmh:0,ambulanceSpeedKmh:999,window:'invalid',seed:Infinity,carId:'bad',lanesMode:0});
  ok(s.ownSpeedKmh===20 && s.ambulanceSpeedKmh===80 && s.window==='closed' && s.seed===DEFAULT_SETTINGS.seed && s.carId==='sedan' && s.lanesMode==='mixed','settings validation');
}
// 12. Same-speed rear ambulance must not be called an overtake.
{
  const st={...DEFAULT_SETTINGS,direction:'behind' as const,envMode:'none' as const,mixEmpty:false,ownSpeedKmh:40,ambulanceSpeedKmh:40};
  const course=generateCourse(st);
  const inter=course.intersections.find(i=>i.event)!;
  ok(ambulancePose(inter,inter.event!,inter.event!.tStart,course).y <= st.ownSpeedKmh/3.6*inter.event!.tStart-19.99,'rear vehicle starts behind');
  const r=new Run(course,st,DEFAULT_FRACTIONS);
  while(!r.finished)r.step(1/60,0);
  ok(r.log().events.length>0 && r.log().events.every(e=>!e.passOccurred && e.speedAtPass===null),'no false overtaking at equal speed');
}
{
  const st={...DEFAULT_SETTINGS,alignEvents:true,envMode:'none' as const,direction:'right' as const};
  const c=generateCourse(st), ev=c.intersections.find(i=>i.event)!.event!, t0=ev.tStart;
  const r=new Run(c,st,DEFAULT_FRACTIONS);
  for(let i=0;i<60;i++)r.step(1/60,1);
  ok(ev.tStart>t0+.1,'unstarted encounter shifts after braking in comparison mode');
}
// 13. Audibility sensitivity: independent physical parameters and RMS-neutral timbre.
{
  const lst={x:0,y:22.3,hx:0,hy:-1}, ca={car,window:'closed' as const};
  for(const level of [90,95,100,105,110]){
    const p=computePath(src,lst,[],ca,level);
    ok(Math.abs(p.inHigh-p20.inHigh-(level-90))<1e-7 && Math.abs(p.inLow-p20.inLow-(level-90))<1e-7,`source ${level} dB changes both received tones by exact offset`);
    ok(Math.abs(openFieldLevel(src,{x:0,y:22.3},1.5,960,true,level)-level)<.05,`20m anchor ${level} dB`);
  }
  const less=computePath(src,lst,[],{...ca,insulationDb:-8},90);
  ok(Math.abs(less.inHigh-p20.inHigh-8)<1e-7 && Math.abs(less.outHigh-p20.outHigh)<1e-7,'insulation affects cabin, not outdoor pressure');
  ok(transmissionLoss(770,0,{...ca,insulationSlope:12})<transmissionLoss(770,0,{...ca,insulationSlope:0}),'frequency-dependent insulation slope');
  const base={...DEFAULT_SETTINGS,...ACOUSTIC_PRESETS.legacy,music:'mid' as const,ac:'mid' as const,rain:true};
  const n1=noiseLevels(40,0,car,base),n2=noiseLevels(40,0,car,{...base,drivingNoiseDb:-15});
  ok(Math.abs(n2.road-n1.road+15)<1e-7 && Math.abs(n2.wind-n1.wind+15)<1e-7 && Math.abs(n2.engine-n1.engine+15)<1e-7,'driving-noise correction only changes driving sources');
  ok(n2.music===n1.music && n2.ac===n1.ac && n2.rain===n1.rain && n2.motor===n1.motor,'independent noise and off sources preserved');
  const old=computePath(src,lst,[],ca,90), modern=computePath(src,lst,[],ca,100);
  const legacyNoise=noiseLevels(40,0,car,{...DEFAULT_SETTINGS,...ACOUSTIC_PRESETS.legacy});
  const modernNoise=noiseLevels(40,0,car,DEFAULT_SETTINGS);
  const ho=estimateHearing(old,.3,legacyNoise,DEFAULT_FRACTIONS,null,0,'classic');
  const hm=estimateHearing(modern,.3,modernNoise,DEFAULT_FRACTIONS,null,0,'modulated');
  ok(hm.snr-ho.snr>13&&hm.snr-ho.snr<16,`new default modeled SNR difference ${(hm.snr-ho.snr).toFixed(1)} dB`);
  for(const s of ['classic','modulated'] as const){
    const p=toneProfile(s),wave=synthesizeSiren(s,44100,5.2);
    ok(Math.abs(clipStats(wave).rms-1)<.02,`normalized ${s} waveform RMS ${clipStats(wave).rms.toFixed(3)}`);
    ok((s==='classic'?p.depth===0:p.depth>0&&p.tremoloHz===10&&p.harmonics[1]>0),'tone structure '+s);
  }
  const previews=matchedPreview([synthesizeSiren('classic',44100,2.6),synthesizeSiren('modulated',44100,2.6)]);
  const a=clipStats(previews[0]),b=clipStats(previews[1]);
  ok(Math.abs(a.rms-b.rms)<1e-6&&Math.max(a.peak,b.peak)<=10**(-12/20)+1e-6,'matched preview RMS and peak headroom');
  const ns=normalizeSettings({sirenLevelDb:999,drivingNoiseDb:-999,insulationDb:Infinity,insulationSlope:-3,toneStyle:'invalid'});
  ok(ns.sirenLevelDb===110&&ns.drivingNoiseDb===-20&&ns.insulationDb===0&&ns.insulationSlope===0&&ns.toneStyle==='modulated','new acoustic settings validated');
}
if (failed) { console.log(`${failed} failed`); process.exit(1); } else console.log('all passed');
