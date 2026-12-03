/**
 * 音響物理（純粋関数）。Web Audio と結果画面の両方がここを使うので、
 * 「聞こえる音」と「グラフの値」は必ず同じ計算から出る。
 */
import { SPEED_OF_SOUND, SIREN, AIR_ABSORPTION_1K, DIFFRACTION, LISTENER, WINDOW, type CarModel } from './assumptions';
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

/**
 * 2つのスピーカーの干渉と指向性による、点 P 方向への音圧の倍率（正面を1とした比）。
 * 各スピーカーから P までの実際の距離で位相を計算するので、打ち消し合う角度は自然に現れる。
 */
export function radiationGain(src: Pose, target: P2, targetZ: number, f: number): number {
  const { speakers } = speakerPositions(src);
  const k = (2 * Math.PI * f) / SPEED_OF_SOUND;
  const back = SIREN.directivityBackLoss.value;
  const zs = SIREN.speakerHeight.value;
  const { center } = speakerPositions(src);
  const rc = Math.hypot(target.x - center.x, target.y - center.y, targetZ - zs);
  let re = 0, im = 0, pow = 0;
  for (const s of speakers) {
    const dx = target.x - s.x, dy = target.y - s.y, dz = targetZ - zs;
    const r = Math.hypot(dx, dy, dz);
    const cos = (dx * src.hx + dy * src.hy) / Math.max(Math.hypot(dx, dy), 1e-6);
    const d = Math.pow(10, (-back * (1 - cos) / 2) / 20);
    re += (d * Math.cos(-k * r)) / r;
    im += (d * Math.sin(-k * r)) / r;
    pow += (d * rc / r) ** 2;
  }
  const n = speakers.length;
  const coh2 = ((re * re + im * im) * rc * rc) / (n * n); // 完全に揃った干渉（正面で1）
  const inc2 = pow / n;                                    // 位相が乱れた場合（正面で1）
  // 実際の道路では地面・建物の反射や空気の揺らぎで打ち消しは完全にならない。
  // その分を「位相がばらばらな成分」として混ぜ、谷の深さを interferenceFloorDb で止める。
  const w = Math.pow(10, SIREN.interferenceFloorDb.value / 10);
  return Math.sqrt((1 - w) * coh2 + w * inc2);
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

export interface CarAcoustics { car: CarModel; window: WindowState }

/** 車体の遮音量 [dB]。質量則で周波数依存、窓が開いていれば窓側（右）からの音がよく入る */
export function transmissionLoss(f: number, azimuth: number, ca: CarAcoustics): number {
  const w = WINDOW[ca.window];
  let tl = ca.car.tl1k + 6 * Math.log2(f / 1000);
  if (ca.window !== 'closed') {
    tl += w.tlDelta;
    tl += WINDOW.farSidePenalty.value * (1 - Math.sin(azimuth)) / 2;
    tl = Math.max(WINDOW.minTl.value, tl);
  }
  return tl;
}

/**
 * 救急車から運転席の耳までの音響計算。
 * 直接音（見通しあり）、建物の角を回り込む回折音、屋根を越える回折音を求め、エネルギーで合成する。
 */
export function computePath(src: Pose, lst: Pose, buildings: Building[], ca: CarAcoustics): PathResult {
  const zs = SIREN.speakerHeight.value, zl = LISTENER.earHeight.value;
  const fH = SIREN.freqHigh.value, fL = SIREN.freqLow.value;
  const Lref = SIREN.refLevel.value, rRef = SIREN.refDistance.value;
  const { center } = speakerPositions(src);
  const S: P2 = center, Lp: P2 = { x: lst.x, y: lst.y };
  const direct = Math.hypot(S.x - Lp.x, S.y - Lp.y, zs - zl);

  // 近くの建物だけを見る
  const minX = Math.min(S.x, Lp.x) - 40, maxX = Math.max(S.x, Lp.x) + 40;
  const minY = Math.min(S.y, Lp.y) - 40, maxY = Math.max(S.y, Lp.y) + 40;
  const near = buildings.filter((b) => b.x1 > minX && b.x0 < maxX && b.y1 > minY && b.y0 < maxY);
  const blockers = near.filter((b) => segmentThroughRect(S, Lp, b) > 0);

  const freeLevel = (f: number, toward: P2, towardZ: number, r: number) =>
    Lref - 20 * LOG10(r / rRef) + dB(radiationGain(src, toward, towardZ, f))
    - (airAbsorption(f, r) - airAbsorption(f, rRef)); // 基準の 90dB は20m地点の実測値なので、空気吸収も20mとの差だけ引く

  let kind: PathKind = 'direct';
  let corner: P2 | null = null;
  let pathLength = direct;
  let outH: number, outL: number;
  let occl = 0;
  let cornerWeight = 0;

  if (blockers.length === 0) {
    // 見通しあり。ただし建物の角に近いと少し減衰する（N<0 の領域）→ 境目で音が跳ねない
    let lossH = 0, lossL = 0;
    for (const b of near) for (const c of corners(b)) {
      const dSeg = distToSegment(c, S, Lp);
      if (dSeg > 12) continue;
      const delta = Math.hypot(S.x - c.x, S.y - c.y) + Math.hypot(c.x - Lp.x, c.y - Lp.y) - Math.hypot(S.x - Lp.x, S.y - Lp.y);
      lossH = Math.max(lossH, diffractionLoss((-2 * delta * fH) / SPEED_OF_SOUND));
      lossL = Math.max(lossL, diffractionLoss((-2 * delta * fL) / SPEED_OF_SOUND));
    }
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
  return {
    kind, outHigh: outH, outLow: outL, inHigh: outH - tlH, inLow: outL - tlL,
    apparent: ap, corner, pathLength, directDistance: direct, occlusionDb: occl, tlDb: tlH, azimuth,
  };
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
