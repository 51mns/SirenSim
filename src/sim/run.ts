/** 1回の走行（または同じ軌跡の再生）の状態と記録 */
import { ambulancePose, ownLaneX, roadHalfWidth, segmentAt, shiftEvent, type Course, type Intersection } from './course';
import { computePath, type PathResult, type Pose } from './acoustics';
import { CAR_MODELS, DRIVING, HEARING, LISTENER, type CarModel } from './assumptions';
import { bandNoise, noiseLevels, totalNoise, type BandFractions, type NoiseLevels } from './noise';
import type { Direction, Env, Settings } from './types';
import { estimateHearing, sustainedDetection } from './hearing';

export interface Frame {
  t: number; y: number; v: number; brake: number; accel: number;
  lanes: number; env: Env;
  ambIdx: number;                 // 救急車がいる交差点の番号（-1ならいない）
  amb: Pose | null;
  path: PathResult | null;
  siren: number;                  // その時点に到達する音のうち優勢な聴覚帯域 [dB SPL]
  sirenHigh: number; sirenLow: number; noiseHigh: number; noiseLow: number;
  frequency: number; snr: number; sirenElapsed: number;
  noiseBand: number;              // 臨界帯域の騒音 [dB SPL]
  noiseTotal: number;             // 全体の車内騒音 [dB(A)]
}

export interface EventResult {
  index: number;                  // 交差点番号
  dir: Direction;
  tStart: number; tCenter: number; tEnd: number;
  tDetect: number | null;         // 仮の検知条件が継続した推定時刻
  tClear: number | null;
  tBrake: number | null;          // 最初にブレーキを踏んだ時刻
  distAtBrake: number | null;     // その時の救急車との距離
  condAtBrake: { lanes: number; env: Env } | null;
  stopMargin: number | null;      // 交差方向: 救急車が中心を通る時刻に、停止線までの余裕 [m]（正なら手前）
  speedAtPass: number | null;     // 対向・後方: すれ違い／追い越し時の自車速度 [km/h]
  contact: boolean;
  passOccurred: boolean; preBraking: boolean;
}

export interface RunLog {
  settings: Settings;
  frames: Frame[];
  events: EventResult[];
  falseBrakes: number;
  finished: boolean;
  audioDiagnostics?: unknown[];
  metadata?: Record<string, unknown>;
}

export class Run {
  t = 0; y = 0; v: number; brake = 0; accel = 0;
  frames: Frame[] = [];
  falseBrakes = 0;
  private braking = false;
  private lastRecord = -1;
  private previousFrame: Frame | null = null;
  private eventDelay = 0;
  finished = false;
  contact = new Set<number>();
  readonly car: CarModel;

  constructor(public course: Course, public st: Settings, public fractions: BandFractions,
              private replay: RunLog | null = null) {
    this.st = { ...st };
    this.fractions = structuredClone(fractions);
    this.v = st.ownSpeedKmh / 3.6;
    this.car = CAR_MODELS.find((c) => c.id === st.carId) ?? CAR_MODELS[1];
  }

  get ownX() { return ownLaneX(); }
  get carAcoustics() { return {car:this.car,window:this.st.window,insulationDb:this.st.insulationDb,insulationSlope:this.st.insulationSlope}; }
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
      const motionTime = a < 0 && v0 + a * dt < 0 ? v0 / -a : dt;
      this.y += ((v0 + this.v) / 2) * motionTime;
      this.t += dt;
      if (this.st.alignEvents) {
        // Freeze any event that has started. Only future events follow accumulated driving delay.
        const delay = Math.max(this.eventDelay, this.t - this.y / vSet);
        const shift = delay - this.eventDelay;
        if (shift > 0) for (const inter of this.course.intersections) {
          if (inter.event && inter.event.tStart > this.t - dt) shiftEvent(inter.event, shift);
        }
        this.eventDelay = delay;
      }
      // 救急車がいないときのブレーキ（理由は未判定）
      const active = this.activeAmbulance();
      const on = this.brake >= 0.1;
      if (on && !this.braking && !active) this.falseBrakes++;
      this.braking = on;
      if (this.y > this.course.length || this.t > 600) this.finished = true;
    }
    const fr = this.current();
    this.checkContact(fr);
    this.previousFrame = fr;
    if (this.t - this.lastRecord >= 1 / 30 - 1e-8 || this.finished) { this.frames.push(fr); this.lastRecord = this.t; }
    return fr;
  }

  current(): Frame {
    const seg = segmentAt(this.course, this.y);
    const act = this.activeAmbulance();
    const n: NoiseLevels = noiseLevels(this.v * 3.6, this.accel, this.car, this.st);
    let path: PathResult | null = null;
    let h = { high: -Infinity, low: -Infinity, noiseHigh: bandNoise(n, this.fractions, 960), noiseLow: bandNoise(n, this.fractions, 770),
      frequency: 960, siren: -Infinity, noise: bandNoise(n, this.fractions, 960), snr: -Infinity };
    const sirenElapsed = act ? this.t - act.inter.event!.tStart : 0;
    if (act) {
      path = computePath(act.pose, this.listener, this.course.buildings, this.carAcoustics, this.st.sirenLevelDb);
      const prev = this.previousFrame?.ambIdx === act.idx ? this.previousFrame : null;
      h = estimateHearing(path, sirenElapsed, n, this.fractions, prev?.path, prev ? this.t - prev.t : 0, this.st.toneStyle);
    }
    return {
      t: this.t, y: this.y, v: this.v, brake: this.brake, accel: this.accel,
      lanes: seg.lanes, env: seg.env,
      ambIdx: act ? act.idx : -1, amb: act ? act.pose : null, path, siren: h.siren,
      sirenHigh: h.high, sirenLow: h.low, noiseHigh: h.noiseHigh, noiseLow: h.noiseLow, frequency: h.frequency, snr: h.snr, sirenElapsed,
      noiseBand: h.noise, noiseTotal: totalNoise(n),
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
    return { settings: { ...this.st }, frames: this.frames, events: evaluate(this), falseBrakes: this.falseBrakes, finished: this.finished };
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
    const win = fr.filter((f) => f.ambIdx === index);
    if (win.length === 0) return;
    const det = sustainedDetection(win, HEARING.detectSnr.value, HEARING.evidenceSeconds.value);
    const clr = sustainedDetection(win, HEARING.clearSnr.value, HEARING.evidenceSeconds.value);
    const before = fr[fr.indexOf(win[0])-1];
    const preBraking = (before?.brake ?? 0) >= 0.1;
    const brk = win.find((f, i) => f.brake >= 0.1 && (i ? win[i-1].brake : before?.brake ?? 0) < 0.1);
    let stopMargin: number | null = null, speedAtPass: number | null = null;
    const crossing = ev.dir === 'left' || ev.dir === 'right';
    let center = ev.tCenter, passOccurred = false;
    if (crossing && ev.tCenter >= win[0].t && ev.tCenter <= win[win.length-1].t) {
      passOccurred = true;
      const atC = interpolateFrame(fr, ev.tCenter);
      const stopY = inter.y - inter.halfWidth - 3;
      stopMargin = stopY - (atC.y + 2.1);
      speedAtPass = atC.v * 3.6;
    } else if (!crossing) {
      // Actual longitudinal encounter, not the nearest sample or a planned crossing.
      for (let i = 1; i < win.length; i++) {
        const a = win[i-1], b = win[i], da = a.amb!.y-a.y, db = b.amb!.y-b.y;
        const crossed = ev.dir === 'behind' ? da < 0 && db >= 0 : da > 0 && db <= 0;
        if (crossed) { const u = da/(da-db); center = a.t+(b.t-a.t)*u; speedAtPass = (a.v+(b.v-a.v)*u)*3.6; passOccurred = true; break; }
      }
    }
    out.push({
      index, dir: ev.dir, tStart: ev.tStart, tCenter: center, tEnd: ev.tEnd,
      tDetect: det, tClear: clr,
      tBrake: brk ? brk.t : null,
      distAtBrake: brk && brk.amb ? Math.hypot(brk.amb.x - run.ownX, brk.amb.y - brk.y) : null,
      condAtBrake: brk ? { lanes: brk.lanes, env: brk.env } : null,
      stopMargin, speedAtPass, contact: run.contact.has(index), passOccurred, preBraking,
    });
  });
  return out;
}

export { roadHalfWidth };
