/**
 * 音響物理（純粋関数）。Web Audio と結果画面の両方がここを使うので、
 * 「聞こえる音」と「グラフの値」は必ず同じ計算から出る。
 */
import { SPEED_OF_SOUND, SIREN, AIR_ABSORPTION_1K, DIFFRACTION, LISTENER, WINDOW, GROUND, FACADE, type CarModel } from './assumptions';
import { type C, c as cx, add, mul, div, cexp, abs, scale, delanyBazley, sphericalQ } from './ground';
import type { Building } from './course';
import type { WindowState } from './types';

export interface Pose { x: number; y: number; hx: number; hy: number }
export interface P2 { x: number; y: number }

export type PathKind = 'direct' | 'diffracted' | 'blocked';
export interface PathResult {
  kind: PathKind;
  /** 車外、耳の位置での音圧 [dB SPL]（960Hz / 770Hz） */
  outHigh: number; outLow: number;
  /** 遮音後、耳での音圧 [dB SPL] */
  inHigh: number; inLow: number;
  /** 音が来る見かけの点（回折なら建物の角） */
  apparent: P2;
  corner: P2 | null;
  /** 伝搬距離 [m]（ドップラーと遅延に使う） */
  pathLength: number;
  directDistance: number;
  /** 回折・遮蔽による減衰（960Hz）[dB] */
  occlusionDb: number;
  /** 遮音量（960Hz）[dB] */
  tlDb: number;
  /** 車の正面から見た音の方向 [rad]（右が正） */
  azimuth: number;
  /** 壁で反射した音（強い順、最大4本）。車外の音圧と、遮音後の音圧 */
  reflections: Reflection[];
  /** 反射を除いた主経路（直接音・回折音＋地面反射）の遮音後の音圧 */
  mainInHigh: number; mainInLow: number;
  /** 主経路にまとめて再生する弱い反射を含む音圧。最強反射は別経路。 */
  renderMainInHigh: number; renderMainInLow: number;
}

export interface Reflection {
  point: P2;            // 壁で反射する点
  outHigh: number; outLow: number;
  inHigh: number; inLow: number;
  pathLength: number;
  azimuth: number;
}

const LOG10 = Math.log10;
const dB = (amp: number) => 20 * LOG10(Math.max(amp, 1e-9));

/** サイレンのスピーカー位置（2個、車両前面に左右へ並ぶ） */
export function speakerPositions(src: Pose) {
  const fwd = SIREN.speakerForwardOffset.value;
  const half = SIREN.speakerSpacing.value / 2;
  const cx = src.x + src.hx * fwd, cy = src.y + src.hy * fwd;
  const px = -src.hy, py = src.hx; // 左方向
  const out: P2[] = [];
  const n = SIREN.speakerCount.value;
  for (let i = 0; i < n; i++) {
    const o = n === 1 ? 0 : -half + (2 * half * i) / (n - 1);
    out.push({ x: cx + px * o, y: cy + py * o });
  }
  return { center: { x: cx, y: cy }, speakers: out };
}

const betaCache = new Map<number, C>();
function groundBeta(f: number): C {
  let b = betaCache.get(f);
  if (!b) { b = div(cx(1), delanyBazley(f, GROUND.flowResistivity.value)); betaCache.set(f, b); }
  return b;
}

/**
 * 2つのスピーカーの干渉・指向性・地面反射による、点 P 方向への音圧の倍率
 * （スピーカー中心から P までの距離 rc の自由空間の点音源を1とした比）。
 * 各スピーカーとその地面の鏡像から P までの実際の距離で位相を計算するので、
 * スピーカー同士が打ち消し合う角度や、地面の反射との干渉は自然に現れる。
 * ground=false で地面反射なし（自由空間）。
 */
export function radiationGain(src: Pose, target: P2, targetZ: number, f: number, ground = true): number {
  const { speakers, center } = speakerPositions(src);
  const k = (2 * Math.PI * f) / SPEED_OF_SOUND;
  const back = SIREN.directivityBackLoss.value;
  const zs = SIREN.speakerHeight.value;
  const rc = Math.hypot(target.x - center.x, target.y - center.y, targetZ - zs);
  const beta = groundBeta(f);
  let sum: C = cx(0); let pow = 0;
  for (const s of speakers) {
    const dx = target.x - s.x, dy = target.y - s.y;
    const rh = Math.hypot(dx, dy);
    const cos = (dx * src.hx + dy * src.hy) / Math.max(rh, 1e-6);
    const d = Math.pow(10, (-back * (1 - cos) / 2) / 20);
    const r1 = Math.hypot(rh, targetZ - zs);
    sum = add(sum, scale(cexp({ re: 0, im: k * r1 }), d / r1));
    pow += (d * rc / r1) ** 2;
    if (ground) {
      const r2 = Math.hypot(rh, targetZ + zs);
      const Q = sphericalQ(k, r2, (targetZ + zs) / r2, beta);
      sum = add(sum, mul(Q, scale(cexp({ re: 0, im: k * r2 }), d / r2)));
      pow += (abs(Q) * d * rc / r2) ** 2;
    }
  }
  const n = speakers.length;
  const coh2 = (abs(sum) ** 2 * rc * rc) / (n * n); // 位相のそろった和
  const inc2 = pow / n;                              // 位相がばらばらの場合
  // 車体による散乱や空気の揺らぎで打ち消しは完全にはならない。その分を位相がばらばらな成分として混ぜる
  const w = Math.pow(10, SIREN.interferenceFloorDb.value / 10);
  return Math.sqrt((1 - w) * coh2 + w * inc2);
}

/** 建物のない場所での、点 target（高さ z）の音圧 [dB SPL]。ground=false で地面反射なし */
export function openFieldLevel(src: Pose, target: P2, z: number, f: number, ground = true, refLevelDb = SIREN.refLevel.value) {
  const { center } = speakerPositions(src);
  const zs = SIREN.speakerHeight.value, rRef = SIREN.refDistance.value;
  const r = Math.hypot(target.x - center.x, target.y - center.y, z - zs);
  const L0 = ground ? sourceLevel(f) : sourceLevelFree(f);
  return L0 + (refLevelDb - SIREN.refLevel.value) - 20 * Math.log10(r / rRef) + 20 * Math.log10(Math.max(radiationGain(src, target, z, f, ground), 1e-9))
    - (airAbsorption(f, r) - airAbsorption(f, rRef));
}
/** 地面がない場合の音源の強さ（比較用） */
export function sourceLevelFree(f: number) {
  const fwd = SIREN.speakerForwardOffset.value, rRef = SIREN.refDistance.value;
  const g = radiationGain({ x: 0, y: 0, hx: 0, hy: 1 }, { x: 0, y: fwd + rRef }, SIREN.refMicHeight.value, f, false);
  const rcRef = Math.hypot(rRef, SIREN.refMicHeight.value - SIREN.speakerHeight.value);
  return SIREN.refLevel.value - 20 * Math.log10(g) + 20 * Math.log10(rcRef / rRef);
}

/** 基準（前方20m・マイク高さ1.5mで 90dB）を満たす音源の強さ [dB]。地面反射込みで合わせる */
const srcLevelCache = new Map<number, number>();
export function sourceLevel(f: number) {
  let L = srcLevelCache.get(f);
  if (L === undefined) {
    const fwd = SIREN.speakerForwardOffset.value, rRef = SIREN.refDistance.value;
    const g = radiationGain({ x: 0, y: 0, hx: 0, hy: 1 }, { x: 0, y: fwd + rRef }, SIREN.refMicHeight.value, f);
    const rcRef = Math.hypot(rRef, SIREN.refMicHeight.value - SIREN.speakerHeight.value);
    L = SIREN.refLevel.value - 20 * Math.log10(g) + 20 * Math.log10(rcRef / rRef);
    srcLevelCache.set(f, L);
  }
  return L;
}

export function airAbsorption(f: number, r: number) {
  return AIR_ABSORPTION_1K.value * Math.pow(f / 1000, 1.5) * r;
}

/** Kurze-Anderson による回折減衰。N<0（見通しがあるが角に近い）でも連続になる。 */
export function diffractionLoss(N: number): number {
  const max = DIFFRACTION.maxAttenuation.value;
  if (N <= -0.2) return 0;
  if (Math.abs(N) < 1e-6) return 5;
  const x = Math.sqrt(2 * Math.PI * Math.abs(N));
  const v = N > 0 ? 5 + 20 * LOG10(x / Math.tanh(x)) : 5 + 20 * LOG10(x / Math.tan(x));
  return Math.max(0, Math.min(max, v));
}

/** 線分 a→b が矩形の内部を通るか（Liang–Barsky）。通る区間の長さを返す（0なら通らない） */
export function segmentThroughRect(a: P2, b: P2, r: Building, eps = 1e-3): number {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - (r.x0 + eps), r.x1 - eps - a.x, a.y - (r.y0 + eps), r.y1 - eps - a.y];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return 0; continue; }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t1) return 0; if (t > t0) t0 = t; }
    else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

function corners(b: Building): P2[] {
  return [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
}

function blocked(a: P2, b: P2, buildings: Building[]) {
  for (const bd of buildings) if (segmentThroughRect(a, b, bd) > 0) return true;
  return false;
}

/** 薄い衝立とみなした屋根越しの経路差 */
function roofDelta(a: P2, b: P2, za: number, zb: number, bd: Building) {
  // 線分上で建物を通過する中点を衝立位置とする
  const dx = b.x - a.x, dy = b.y - a.y; const L = Math.hypot(dx, dy);
  let tIn = 1, tOut = 0;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40; const x = a.x + dx * t, y = a.y + dy * t;
    if (x > bd.x0 && x < bd.x1 && y > bd.y0 && y < bd.y1) { tIn = Math.min(tIn, t); tOut = Math.max(tOut, t); }
  }
  const tm = (tIn + tOut) / 2;
  const d1 = L * tm, d2 = L * (1 - tm);
  const H = bd.h + bd.roof * 0.5; // 切妻屋根は平均の高さで近似
  return Math.hypot(d1, H - za) + Math.hypot(d2, H - zb) - Math.hypot(L, zb - za);
}

export interface CarAcoustics { car: CarModel; window: WindowState; insulationDb?: number; insulationSlope?: number }

/** 車体の遮音量 [dB]。質量則で周波数依存、窓が開いていれば窓側（右）からの音がよく入る */
export function transmissionLoss(f: number, azimuth: number, ca: CarAcoustics): number {
  const w = WINDOW[ca.window];
  let tl = ca.car.tl1k + (ca.insulationDb ?? 0) + (ca.insulationSlope ?? 6) * Math.log2(f / 1000);
  if (ca.window !== 'closed') {
    tl += w.tlDelta;
    tl += WINDOW.farSidePenalty.value * (1 - Math.sin(azimuth)) / 2;
    tl = Math.max(WINDOW.minTl.value, tl);
  }
  return Math.max(0, tl);
}

/**
 * 救急車から運転席の耳までの音響計算。
 * 直接音（見通しあり）、建物の角を回り込む回折音、屋根を越える回折音を求め、エネルギーで合成する。
 */
export function computePath(src: Pose, lst: Pose, buildings: Building[], ca: CarAcoustics, refLevelDb = SIREN.refLevel.value): PathResult {
  const zs = SIREN.speakerHeight.value, zl = LISTENER.earHeight.value;
  const fH = SIREN.freqHigh.value, fL = SIREN.freqLow.value;
  const rRef = SIREN.refDistance.value;
  const { center } = speakerPositions(src);
  const S: P2 = center, Lp: P2 = { x: lst.x, y: lst.y };
  const direct = Math.hypot(S.x - Lp.x, S.y - Lp.y, zs - zl);

  // 近くの建物だけを見る
  const minX = Math.min(S.x, Lp.x) - 40, maxX = Math.max(S.x, Lp.x) + 40;
  const minY = Math.min(S.y, Lp.y) - 40, maxY = Math.max(S.y, Lp.y) + 40;
  const near = buildings.filter((b) => b.x1 > minX && b.x0 < maxX && b.y1 > minY && b.y0 < maxY);
  const blockers = near.filter((b) => segmentThroughRect(S, Lp, b) > 0);

  // toward: 音が出ていく方向の点。r: 経路の長さ。地面反射の干渉は「toward の方向に r だけ離れた点」で計算する
  const freeLevel = (f: number, toward: P2, towardZ: number, r: number) => {
    const dx = toward.x - S.x, dy = toward.y - S.y, d = Math.hypot(dx, dy) || 1;
    const rh = Math.sqrt(Math.max(r * r - (towardZ - zs) ** 2, 0.01));
    const virt = { x: S.x + (dx / d) * rh, y: S.y + (dy / d) * rh };
    return sourceLevel(f) + (refLevelDb - SIREN.refLevel.value) - 20 * LOG10(r / rRef) + dB(radiationGain(src, virt, towardZ, f))
      - (airAbsorption(f, r) - airAbsorption(f, rRef)); // 設定した20m基準との差だけ空気吸収を引く
  };

  let kind: PathKind = 'direct';
  let corner: P2 | null = null;
  let pathLength = direct;
  let outH: number, outL: number;
  let occl = 0;
  let cornerWeight = 0;

  if (blockers.length === 0) {
    // 見通しあり。ただし建物の角に近いと少し減衰する（N<0 の領域）→ 境目で音が跳ねない
    const [lossH, lossL] = edgeLoss(S, Lp, near, fH, fL);
    outH = freeLevel(fH, Lp, zl, direct) - lossH;
    outL = freeLevel(fL, Lp, zl, direct) - lossL;
    occl = lossH;
  } else {
    // 角を回る経路。見通しが通る角はすべて使い、エネルギーで合成する（経路が入れ替わっても音が跳ねない）
    const dSL = Math.hypot(S.x - Lp.x, S.y - Lp.y);
    type CP = { c: P2; delta: number; valid: boolean; r: number };
    const cps: CP[] = [];
    for (const b of blockers) for (const c0 of corners(b)) {
      const c = {
        x: c0.x + Math.sign(c0.x - (b.x0 + b.x1) / 2) * 0.05,
        y: c0.y + Math.sign(c0.y - (b.y0 + b.y1) / 2) * 0.05,
      };
      const delta = Math.hypot(S.x - c.x, S.y - c.y) + Math.hypot(c.x - Lp.x, c.y - Lp.y) - dSL;
      const valid = !blocked(S, c, near) && !blocked(c, Lp, near);
      cps.push({ c, delta, valid, r: Math.hypot(S.x - c.x, S.y - c.y, zs - zl) + Math.hypot(c.x - Lp.x, c.y - Lp.y) });
    }
    let used = cps.filter((p) => p.valid);
    let cornerPenalty = 0;
    if (used.length === 0) {
      used = [cps.reduce((a, b) => (b.delta < a.delta ? b : a))];
      cornerPenalty = DIFFRACTION.extraPerBuilding.value;
    }
    let eCH = 0, eCL = 0, wr = 0, wx = 0, wy = 0;
    for (const p of used) {
      const lh = freeLevel(fH, p.c, zl, p.r) - diffractionLoss((2 * p.delta * fH) / SPEED_OF_SOUND) - cornerPenalty;
      const ll = freeLevel(fL, p.c, zl, p.r) - diffractionLoss((2 * p.delta * fL) / SPEED_OF_SOUND) - cornerPenalty;
      const e = 10 ** (lh / 10);
      eCH += e; eCL += 10 ** (ll / 10);
      wr += e * p.r; wx += e * p.c.x; wy += e * p.c.y;
    }
    const extraBuildings = (blockers.length - 1) * DIFFRACTION.extraPerBuilding.value;
    // 屋根越え（いちばん効く建物）
    let roofLossH = 0, roofLossL = 0;
    for (const b of blockers) {
      const d = roofDelta(S, Lp, zs, zl, b);
      roofLossH = Math.max(roofLossH, diffractionLoss((2 * d * fH) / SPEED_OF_SOUND));
      roofLossL = Math.max(roofLossL, diffractionLoss((2 * d * fL) / SPEED_OF_SOUND));
    }
    const rH = freeLevel(fH, Lp, zl, direct) - roofLossH - extraBuildings;
    const rL = freeLevel(fL, Lp, zl, direct) - roofLossL - extraBuildings;
    const eRH = 10 ** (rH / 10);
    outH = 10 * LOG10(eCH + eRH);
    outL = 10 * LOG10(eCL + 10 ** (rL / 10));
    const cornerDominates = eCH >= eRH;
    kind = cornerPenalty === 0 && cornerDominates ? 'diffracted' : 'blocked';
    // 経路長と見かけの方向は、角経路と屋根経路のエネルギー比で混ぜる（切り替わりで音程や定位が跳ねないように）
    corner = { x: wx / eCH, y: wy / eCH };
    cornerWeight = eCH / (eCH + eRH);
    pathLength = cornerWeight * (wr / eCH) + (1 - cornerWeight) * direct;
    occl = freeLevel(fH, Lp, zl, direct) - outH;
  }

  const ap = corner
    ? { x: corner.x * cornerWeight + S.x * (1 - cornerWeight), y: corner.y * cornerWeight + S.y * (1 - cornerWeight) }
    : S;
  const azimuth = relativeAzimuth(lst, ap);
  const tlH = transmissionLoss(fH, azimuth, ca);
  const tlL = transmissionLoss(fL, azimuth, ca);

  // 壁での1回反射（鏡像法）。直接音とは向きも経路長も違い、走行中は位相がすぐ変わるのでエネルギーで足す
  const refl: Reflection[] = [];
  const reachable = reflectionCandidates(S, Lp, buildings);
  for (const rc of reachable) {
    const { point, image, rho, edgeW, bld } = rc;
    const r = Math.hypot(image.x - S.x, image.y - S.y, zl - zs);
    const others = near.filter((x) => x !== bld); // 反射する壁の端は edgeW で扱う
    const [eH, eL] = [edgeLoss(S, point, others, fH, fL), edgeLoss(point, Lp, others, fH, fL)];
    const extra = 10 * LOG10(rho * edgeW);
    const oh = freeLevel(fH, image, zl, r) + extra - Math.max(eH[0], eL[0]);
    const ol = freeLevel(fL, image, zl, r) + extra - Math.max(eH[1], eL[1]);
    const az = relativeAzimuth(lst, point);
    refl.push({ point, outHigh: oh, outLow: ol, inHigh: oh - transmissionLoss(fH, az, ca), inLow: ol - transmissionLoss(fL, az, ca), pathLength: r, azimuth: az });
  }
  refl.sort((a, b) => Math.max(b.inHigh, b.inLow) - Math.max(a.inHigh, a.inLow));
  const mainInH = outH - tlH, mainInL = outL - tlL;
  const tot = (main: number, k: 'outHigh' | 'outLow' | 'inHigh' | 'inLow') => dbSum(main, ...refl.map((x) => x[k]));
  return {
    kind, outHigh: tot(outH, 'outHigh'), outLow: tot(outL, 'outLow'), inHigh: tot(mainInH, 'inHigh'), inLow: tot(mainInL, 'inLow'),
    apparent: ap, corner, pathLength, directDistance: direct, occlusionDb: occl, tlDb: tlH, azimuth,
    reflections: refl.slice(0, 4).map((x) => ({ ...x, point: { x: +x.point.x.toFixed(2), y: +x.point.y.toFixed(2) } })),
    mainInHigh: mainInH, mainInLow: mainInL,
    renderMainInHigh: dbSum(mainInH, ...refl.slice(1).map(x => x.inHigh)),
    renderMainInLow: dbSum(mainInL, ...refl.slice(1).map(x => x.inLow)),
  };
}

/** 見通しがあっても、線分の近くに建物の角があると少し減衰する（Kurze–Anderson の N<0 側）。[960Hz, 770Hz] */
function edgeLoss(a: P2, b: P2, near: Building[], fH: number, fL: number): [number, number] {
  let lossH = 0, lossL = 0;
  const dAB = Math.hypot(a.x - b.x, a.y - b.y);
  for (const bd of near) for (const c of corners(bd)) {
    if (distToSegment(c, a, b) > 12) continue;
    const delta = Math.hypot(a.x - c.x, a.y - c.y) + Math.hypot(c.x - b.x, c.y - b.y) - dAB;
    lossH = Math.max(lossH, diffractionLoss((-2 * delta * fH) / SPEED_OF_SOUND));
    lossL = Math.max(lossL, diffractionLoss((-2 * delta * fL) / SPEED_OF_SOUND));
  }
  return [lossH, lossL];
}

interface ReflCandidate { point: P2; image: P2; rho: number; edgeW: number; bld: Building }
/**
 * 鏡像法による壁での1回反射。建物の4面それぞれについて、聴取者を壁の面で折り返した鏡像を作り、
 * 音源→鏡像の直線が壁を横切る点を反射点とする。音源→反射点、反射点→聴取者が他の建物で遮られないものだけ使う。
 * 壁の端に近い反射点は、フレネル帯の一部しか壁に当たらないので弱める（端をまたいでも音が跳ねない）。
 */
export function reflectionCandidates(S: P2, Lp: P2, buildings: Building[]): ReflCandidate[] {
  const out: ReflCandidate[] = [];
  const minX = Math.min(S.x, Lp.x) - 60, maxX = Math.max(S.x, Lp.x) + 60;
  const minY = Math.min(S.y, Lp.y) - 60, maxY = Math.max(S.y, Lp.y) + 60;
  const near = buildings.filter((b) => b.x1 > minX && b.x0 < maxX && b.y1 > minY && b.y0 < maxY);
  const lambda = SPEED_OF_SOUND / SIREN.freqHigh.value;
  for (const b of near) {
    const rho = b.kind === 'office'
      ? (1 - FACADE.officeAbsorption.value) * (1 - FACADE.officeScattering.value)
      : (1 - FACADE.houseAbsorption.value) * (1 - FACADE.houseScattering.value);
    // 面: axis 0 は x=const の面（法線 ±x）、axis 1 は y=const の面
    const faces: [0 | 1, number, number, number, number][] = [
      [0, b.x0, -1, b.y0, b.y1], [0, b.x1, 1, b.y0, b.y1],
      [1, b.y0, -1, b.x0, b.x1], [1, b.y1, 1, b.x0, b.x1],
    ];
    for (const [axis, pos, ns, lo, hi] of faces) {
      const sA = axis === 0 ? S.x : S.y, lA = axis === 0 ? Lp.x : Lp.y;
      if ((sA - pos) * ns < 0.3 || (lA - pos) * ns < 0.3) continue; // 両方が壁の外側にいる
      const imgA = 2 * pos - lA;
      const t = (pos - sA) / (imgA - sA);
      const sB = axis === 0 ? S.y : S.x, lB = axis === 0 ? Lp.y : Lp.x;
      const along = sB + (lB - sB) * t;
      // 壁の端からの距離（内側が正）とフレネル帯の半径
      const e = Math.min(along - lo, hi - along);
      const d1 = Math.hypot(pos - sA, along - sB), d2 = Math.hypot(pos - lA, along - lB);
      const a = Math.sqrt((lambda * d1 * d2) / Math.max(d1 + d2, 1e-6));
      if (e < -a) continue;
      const edgeW = Math.min(1, Math.max(0, 0.5 + e / (2 * a))) ** 2;
      if (edgeW < 0.01) continue;
      const point = axis === 0 ? { x: pos + ns * 0.05, y: along } : { x: along, y: pos + ns * 0.05 };
      if (blocked(S, point, near) || blocked(point, Lp, near)) continue;
      const image = axis === 0 ? { x: imgA, y: Lp.y } : { x: Lp.x, y: imgA };
      out.push({ point, image, rho, edgeW, bld: b });
    }
  }
  return out;
}

/** 聴取者の正面を0、右を正とした方向 [rad] */
export function relativeAzimuth(lst: Pose, p: P2) {
  const dx = p.x - lst.x, dy = p.y - lst.y;
  const fwd = dx * lst.hx + dy * lst.hy;
  const right = dx * lst.hy - dy * lst.hx; // 右方向ベクトル = (hy, -hx)
  return Math.atan2(right, fwd);
}

export function distToSegment(p: P2, a: P2, b: P2) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** dB の電力和 */
export function dbSum(...levels: number[]) {
  let s = 0; for (const l of levels) if (isFinite(l)) s += 10 ** (l / 10);
  return s > 0 ? 10 * LOG10(s) : -Infinity;
}
