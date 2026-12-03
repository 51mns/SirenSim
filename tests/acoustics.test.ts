import { radiationGain, diffractionLoss, computePath, segmentThroughRect, airAbsorption, transmissionLoss } from '../src/sim/acoustics';
import { CAR_MODELS } from '../src/sim/assumptions';
import { generateCourse } from '../src/sim/course';
import { DEFAULT_SETTINGS } from '../src/sim/types';
import { Run } from '../src/sim/run';
import { DEFAULT_FRACTIONS, noiseLevels, totalNoise } from '../src/sim/noise';
import { makeNoise, analyze } from '../src/sim/spectra';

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
ok(nullDb < -10 && nullDb > -20, `打ち消し角での谷の深さ ${nullDb.toFixed(1)} dB（反射などで完全には消えない: -10〜-20dB）`);

// 2. 正面20mで90dB
const car = CAR_MODELS[1];
const p20 = computePath(src, { x: 0, y: 2.3 + 20, hx: 0, hy: -1 }, [], { car, window: 'closed' });
ok(Math.abs(p20.outHigh - 90) < 0.05 && Math.abs(p20.outLow - 90) < 0.05, `正面20mの車外音圧 ${p20.outHigh.toFixed(2)} / ${p20.outLow.toFixed(2)} dB（基準 90dB）`);
// 2b. 距離が2倍で -6.02dB と空気吸収の差だけ下がる
{
  const at = (d: number) => computePath(src, { x: 0, y: 2.3 + d, hx: 0, hy: -1 }, [], { car, window: 'closed' });
  for (const d of [10, 20, 40, 80]) {
    const a = at(d), b = at(2 * d);
    const ra = Math.hypot(d, 0.7), rb = Math.hypot(2 * d, 0.7);
    const expect = -20 * Math.log10(rb / ra) - (airAbsorption(960, rb) - airAbsorption(960, ra));
    const step = b.outHigh - a.outHigh;
    ok(Math.abs(step - expect) < 0.05, `${d}m→${2 * d}m: ${step.toFixed(2)} dB（期待 ${expect.toFixed(2)}）`);
  }
}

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
ok(open.inHigh - closed.inHigh > 12, `窓全開で車内のサイレンが ${(open.inHigh - closed.inHigh).toFixed(1)} dB 大きい`);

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
  const st = { ...DEFAULT_SETTINGS, window: 'closed' as const, music: 'off' as const, ac: 'off' as const, surface: 'normal' as const, rain: false };
  for (const v of [40, 60]) {
    const t = totalNoise(noiseLevels(v, 0, sedan, st));
    ok(t >= 58 && t <= 68, `一般乗用車 ${v}km/h の車内騒音 ${t.toFixed(1)} dB(A)（58〜68）`);
  }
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

if (failed) { console.log(`${failed} failed`); process.exit(1); } else console.log('all passed');
