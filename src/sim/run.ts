/** 1回の走行（または同じ軌跡の再生）の状態と記録 */
import { ambulancePose, ownLaneX, roadHalfWidth, segmentAt, type Course, type Intersection } from './course';
import { computePath, type PathResult, type Pose } from './acoustics';
import { CAR_MODELS, DRIVING, HEARING, LISTENER, type CarModel } from './assumptions';
import { bandNoise, noiseLevels, totalNoise, type BandFractions, type NoiseLevels } from './noise';
import type { Direction, Env, Settings } from './types';

export interface Frame {
  t: number; y: number; v: number; brake: number; accel: number;
  lanes: number; env: Env;
  ambIdx: number;                 // 救急車がいる交差点の番号（-1ならいない）
  amb: Pose | null;
  path: PathResult | null;
  siren: number;                  // 耳でのサイレン音圧（960/770の大きい方）[dB SPL]
  noiseBand: number;              // 臨界帯域の騒音 [dB SPL]
  noiseTotal: number;             // 全体の車内騒音 [dB SPL]
}

export interface EventResult {
  index: number;                  // 交差点番号
  dir: Direction;
  tStart: number; tCenter: number; tEnd: number;
  tDetect: number | null;         // 物理的に聞こえ始めた推定時刻
  tClear: number | null;
  tBrake: number | null;          // 最初にブレーキを踏んだ時刻
  distAtBrake: number | null;     // その時の救急車との距離
  condAtBrake: { lanes: number; env: Env } | null;
  stopMargin: number | null;      // 交差方向: 救急車が中心を通る時刻に、停止線までの余裕 [m]（正なら手前）
  speedAtPass: number | null;     // 対向・後方: すれ違い／追い越し時の自車速度 [km/h]
  contact: boolean;
}

export interface RunLog {
  settings: Settings;
  frames: Frame[];
  events: EventResult[];
  falseBrakes: number;
  finished: boolean;
}

export class Run {
  t = 0; y = 0; v: number; brake = 0; accel = 0;
  frames: Frame[] = [];
  falseBrakes = 0;
  private braking = false;
  private lastRecord = -1;
  finished = false;
  contact = new Set<number>();
  readonly car: CarModel;

  constructor(public course: Course, public st: Settings, public fractions: BandFractions,
              private replay: RunLog | null = null) {
    this.v = st.ownSpeedKmh / 3.6;
    this.car = CAR_MODELS.find((c) => c.id === st.carId) ?? CAR_MODELS[1];
  }

  get ownX() { return ownLaneX(); }
  get listener(): Pose { return { x: this.ownX + LISTENER.driverOffset.value, y: this.y, hx: 0, hy: 1 }; }

  /** 時刻 t で鳴っている救急車 */
  activeAmbulance(t = this.t): { idx: number; inter: Intersection; pose: Pose } | null {
    const ints = this.course.intersections;
    for (let i = 0; i < ints.length; i++) {
      const ev = ints[i].event;
      if (ev && t >= ev.tStart && t <= ev.tEnd) return { idx: i, inter: ints[i], pose: ambulancePose(ints[i], ev, t, this.course) };
    }
    return null;
  }

  step(dt: number, brakeInput: number) {
    if (this.finished) return this.current();
    if (this.replay) {
      this.t += dt;
      const f = interpolateFrame(this.replay.frames, this.t);
      this.y = f.y; this.accel = dt > 0 ? (f.v - this.v) / dt : 0; this.v = f.v; this.brake = f.brake;
      if (this.t >= this.replay.frames[this.replay.frames.length - 1].t) this.finished = true;
    } else {
      this.brake = Math.max(0, Math.min(1, brakeInput));
      const vSet = this.st.ownSpeedKmh / 3.6;
      let a: number;
      if (this.brake > 0.001) a = -this.brake * DRIVING.maxDecel.value;
      else a = this.v < vSet ? Math.min(DRIVING.resumeAccel.value, (vSet - this.v) / dt) : 0;
      const v0 = this.v;
      this.v = Math.max(0, this.v + a * dt);
      this.accel = dt > 0 ? (this.v - v0) / dt : 0;
      this.y += ((v0 + this.v) / 2) * dt;
      this.t += dt;
      // 救急車がいないのにブレーキ（誤反応）
      const active = this.activeAmbulance();
      const on = this.brake >= 0.1;
      if (on && !this.braking && !active) this.falseBrakes++;
      this.braking = on;
      if (this.y > this.course.length || this.t > 600) this.finished = true;
    }
    const fr = this.current();
    this.checkContact(fr);
    if (this.t - this.lastRecord >= 1 / 30 || this.finished) { this.frames.push(fr); this.lastRecord = this.t; }
    return fr;
  }

  current(): Frame {
    const seg = segmentAt(this.course, this.y);
    const act = this.activeAmbulance();
    const n: NoiseLevels = noiseLevels(this.v * 3.6, this.accel, this.car, this.st);
    let path: PathResult | null = null;
    let siren = -Infinity;
    if (act) {
      path = computePath(act.pose, this.listener, this.course.buildings, { car: this.car, window: this.st.window });
      siren = Math.max(path.inHigh, path.inLow);
    }
    return {
      t: this.t, y: this.y, v: this.v, brake: this.brake, accel: this.accel,
      lanes: seg.lanes, env: seg.env,
      ambIdx: act ? act.idx : -1, amb: act ? act.pose : null, path, siren,
      noiseBand: bandNoise(n, this.fractions), noiseTotal: totalNoise(n),
    };
  }

  noise(): NoiseLevels { return noiseLevels(this.v * 3.6, this.accel, this.car, this.st); }

  private checkContact(fr: Frame) {
    if (!fr.amb || fr.ambIdx < 0) return;
    const ev = this.course.intersections[fr.ambIdx].event!;
    if (ev.dir !== 'left' && ev.dir !== 'right') return;
    // 自車: x = ownX ± 0.9, y ∈ [y-2.6, y+2.1]（y は運転者の頭の位置）
    const ox0 = this.ownX - 0.9, ox1 = this.ownX + 0.9, oy0 = fr.y - 2.6, oy1 = fr.y + 2.1;
    const a = fr.amb;
    const ax0 = a.x - 2.5, ax1 = a.x + 2.5, ay0 = a.y - 1.0, ay1 = a.y + 1.0;
    if (ox1 > ax0 && ox0 < ax1 && oy1 > ay0 && oy0 < ay1) this.contact.add(fr.ambIdx);
  }

  log(): RunLog {
    return { settings: this.st, frames: this.frames, events: evaluate(this), falseBrakes: this.falseBrakes, finished: this.finished };
  }
}

export function interpolateFrame(frames: Frame[], t: number): Frame {
  if (t <= frames[0].t) return frames[0];
  let lo = 0, hi = frames.length - 1;
  if (t >= frames[hi].t) return frames[hi];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (frames[m].t <= t) lo = m; else hi = m; }
  const a = frames[lo], b = frames[hi]; const u = (t - a.t) / (b.t - a.t || 1);
  return { ...a, t, y: a.y + (b.y - a.y) * u, v: a.v + (b.v - a.v) * u, brake: u < 0.5 ? a.brake : b.brake };
}

function evaluate(run: Run): EventResult[] {
  const out: EventResult[] = [];
  const fr = run.frames;
  run.course.intersections.forEach((inter, index) => {
    const ev = inter.event; if (!ev) return;
    const win = fr.filter((f) => f.t >= ev.tStart && f.t <= ev.tEnd);
    if (win.length === 0) return;
    const snr = (f: Frame) => f.siren - f.noiseBand;
    const det = win.find((f) => snr(f) >= HEARING.detectSnr.value);
    const clr = win.find((f) => snr(f) >= HEARING.clearSnr.value);
    const brk = win.find((f) => f.brake >= 0.1);
    let stopMargin: number | null = null, speedAtPass: number | null = null;
    const crossing = ev.dir === 'left' || ev.dir === 'right';
    if (crossing) {
      const atC = interpolateFrame(fr, ev.tCenter);
      const stopY = inter.y - inter.halfWidth - 3;
      stopMargin = stopY - (atC.y + 2.1);
      speedAtPass = atC.v * 3.6;
    } else {
      // すれ違い・追い越しの瞬間（救急車との縦方向の距離が最小）
      let best: Frame | null = null; let bd = Infinity;
      for (const f of win) if (f.amb) { const d = Math.abs(f.amb.y - f.y); if (d < bd) { bd = d; best = f; } }
      if (best) speedAtPass = best.v * 3.6;
    }
    out.push({
      index, dir: ev.dir, tStart: ev.tStart, tCenter: ev.tCenter, tEnd: ev.tEnd,
      tDetect: det ? det.t : null, tClear: clr ? clr.t : null,
      tBrake: brk ? brk.t : null,
      distAtBrake: brk && brk.amb ? Math.hypot(brk.amb.x - run.ownX, brk.amb.y - brk.y) : null,
      condAtBrake: brk ? { lanes: brk.lanes, env: brk.env } : null,
      stopMargin, speedAtPass, contact: run.contact.has(index),
    });
  });
  return out;
}

export { roadHalfWidth };
