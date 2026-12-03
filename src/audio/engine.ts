/**
 * Web Audio のグラフ。音圧 [dB SPL] を受け取り、REF_DB を振幅1として出力する。
 * サイレン: 960Hz / 770Hz の発振器 → ピー・ポーの切り替え → 方向ごとの音圧 → 遅延（距離に応じて変わる＝ドップラー）
 *          → 倍音のローパス → 立体音響（HRTF）→ 出力
 * 騒音: 生成済みの波形をループ再生し、速度などに合わせて音量を変える。
 */
import { SIREN, SPEED_OF_SOUND } from '../sim/assumptions';
import { makeNoise, type NoiseKind } from '../sim/spectra';
import type { BandFractions, NoiseLevels } from '../sim/noise';
import { DEFAULT_FRACTIONS } from '../sim/noise';
import type { PathResult } from '../sim/acoustics';
import type { Surface } from '../sim/types';
import { Music } from './music';

const REF_DB = 90; // この音圧を振幅1とする（あとで master で全体を持ち上げる）
const amp = (db: number) => (isFinite(db) && db > -150 ? Math.pow(10, (db - REF_DB) / 20) : 0);
const TC = 0.04; // パラメータ変化の時定数 [s]
/** AudioParam に NaN や無限大を渡すと例外になるので、必ず有限の値にする */
const fin = (x: number, fallback = 0) => (Number.isFinite(x) ? x : fallback);
function setT(p: AudioParam | undefined, v: number, t: number, tc: number) { p?.setTargetAtTime(fin(v), t, tc); }

export class AudioEngine {
  ctx: AudioContext;
  master: GainNode;
  private sirenGateH: GainNode; private sirenGateL: GainNode;
  private sirenSpH: GainNode; private sirenSpL: GainNode;
  private delay: DelayNode; private sirenLp: BiquadFilterNode; private panner: PannerNode;
  private oscH: OscillatorNode; private oscL: OscillatorNode;
  private gateScheduledUntil = 0; private gateHigh = true; private sirenOn = false;
  private noise: Partial<Record<NoiseKind, { src: AudioBufferSourceNode; gain: GainNode }>> = {};
  private engOsc: OscillatorNode; private engOsc2: OscillatorNode; private engGain: GainNode; private engLp: BiquadFilterNode;
  private motOsc: OscillatorNode; private motGain: GainNode;
  private music: Music;
  fractions: BandFractions = { ...DEFAULT_FRACTIONS };
  private started = false;

  constructor() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = 0.003; limiter.release.value = 0.1;
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.master.connect(limiter).connect(ctx.destination);

    // サイレン
    const h = SIREN.harmonics.value;
    const wave = ctx.createPeriodicWave(new Float32Array([0, ...h]), new Float32Array(h.length + 1));
    const hNorm = Math.sqrt(h.reduce((s, x) => s + x * x, 0) / 2); // 波形のRMS
    this.oscH = ctx.createOscillator(); this.oscH.frequency.value = SIREN.freqHigh.value; this.oscH.setPeriodicWave(wave);
    this.oscL = ctx.createOscillator(); this.oscL.frequency.value = SIREN.freqLow.value; this.oscL.setPeriodicWave(wave);
    this.sirenGateH = ctx.createGain(); this.sirenGateH.gain.value = 0;
    this.sirenGateL = ctx.createGain(); this.sirenGateL.gain.value = 0;
    this.sirenSpH = ctx.createGain(); this.sirenSpH.gain.value = 0;
    this.sirenSpL = ctx.createGain(); this.sirenSpL.gain.value = 0;
    const norm = ctx.createGain(); norm.gain.value = 1 / hNorm; // 基本波のRMSが1になるよう（倍音分はローパスで削る前提）
    this.delay = ctx.createDelay(5);
    this.sirenLp = ctx.createBiquadFilter(); this.sirenLp.type = 'lowpass'; this.sirenLp.frequency.value = 4000;
    this.panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'linear', rolloffFactor: 0, refDistance: 1, maxDistance: 1e4 });
    this.oscH.connect(this.sirenGateH).connect(this.sirenSpH).connect(norm);
    this.oscL.connect(this.sirenGateL).connect(this.sirenSpL).connect(norm);
    norm.connect(this.delay).connect(this.sirenLp).connect(this.panner).connect(this.master);

    // エンジン（点火周波数ののこぎり波＋半分の周波数）
    this.engOsc = ctx.createOscillator(); this.engOsc.type = 'sawtooth';
    this.engOsc2 = ctx.createOscillator(); this.engOsc2.type = 'triangle';
    const e2 = ctx.createGain(); e2.gain.value = 0.6;
    this.engLp = ctx.createBiquadFilter(); this.engLp.type = 'lowpass'; this.engLp.frequency.value = 380; this.engLp.Q.value = 0.9;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.engOsc.connect(this.engLp); this.engOsc2.connect(e2).connect(this.engLp);
    this.engLp.connect(this.engGain).connect(this.master);
    // モーター音
    this.motOsc = ctx.createOscillator(); this.motOsc.type = 'sine';
    this.motGain = ctx.createGain(); this.motGain.gain.value = 0;
    this.motOsc.connect(this.motGain).connect(this.master);

    this.music = new Music(ctx, this.master);
  }

  /** 騒音の波形を作ってループ再生を始める（ユーザー操作の後に呼ぶ） */
  async start(surface: Surface) {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.started) return;
    this.started = true;
    const sr = this.ctx.sampleRate;
    const kinds: NoiseKind[] = ['road', 'roadRough', 'wind', 'ac', 'rain'];
    for (const k of kinds) {
      const nb = makeNoise(k, sr, 4);
      const buf = this.ctx.createBuffer(1, nb.data.length, sr);
      buf.copyToChannel(nb.data as Float32Array<ArrayBuffer>, 0);
      const src = this.ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const gain = this.ctx.createGain(); gain.gain.value = 0;
      src.connect(gain).connect(this.master); src.start();
      this.noise[k] = { src, gain };
      if (k === 'road' && surface !== 'rough') this.fractions.road = nb.bandFractionDb;
      if (k === 'roadRough' && surface === 'rough') this.fractions.road = nb.bandFractionDb;
      if (k === 'wind') this.fractions.wind = nb.bandFractionDb;
      if (k === 'ac') this.fractions.ac = nb.bandFractionDb;
      if (k === 'rain') this.fractions.rain = nb.bandFractionDb;
    }
    this.oscH.start(); this.oscL.start(); this.engOsc.start(); this.engOsc2.start(); this.motOsc.start();
  }

  setVolumeDb(db: number) {
    setT(this.master.gain, Math.pow(10, db / 20), this.ctx.currentTime, 0.05);
  }

  /** 騒音の更新 */
  updateNoise(n: NoiseLevels, surface: Surface, cylinders: number, musicOn: boolean) {
    const t = this.ctx.currentTime;
    const set = (k: NoiseKind, db: number) => setT(this.noise[k]?.gain.gain, amp(db), t, TC);
    set('road', surface === 'rough' ? -200 : n.road);
    set('roadRough', surface === 'rough' ? n.road : -200);
    set('wind', n.wind); set('ac', n.ac); set('rain', n.rain);
    // エンジン: のこぎり波をローパスした RMS ≈ 0.45（概算）
    if (cylinders > 0 && n.engineOn) {
      const f = (n.rpm / 60) * (cylinders / 2);
      setT(this.engOsc.frequency, f, t, 0.08);
      setT(this.engOsc2.frequency, f / 2, t, 0.08);
      setT(this.engLp.frequency, Math.min(900, 200 + f * 2), t, 0.1);
      setT(this.engGain.gain, amp(n.engine) / 0.45, t, 0.15);
    } else setT(this.engGain.gain, 0, t, 0.2);
    // モーター音（正弦波 RMS 0.707）
    if (n.motor > -150) setT(this.motGain.gain, amp(n.motor) / 0.707, t, TC);
    else setT(this.motGain.gain, 0, t, TC);
    this.music.set(musicOn ? amp(n.music) : 0);
  }

  setMotorSpeed(vKmh: number) {
    setT(this.motOsc.frequency, 200 + vKmh * 30, this.ctx.currentTime, 0.1);
  }

  /** サイレンの開始。ピー・ポーの切り替えを先まで予約していく */
  sirenStart(path: PathResult) {
    if (this.sirenOn) return;
    this.sirenOn = true;
    const t = this.ctx.currentTime;
    this.delay.delayTime.cancelScheduledValues(t);
    this.delay.delayTime.setValueAtTime(fin(Math.min(4.9, path.pathLength / SPEED_OF_SOUND), 0.1), t);
    this.gateScheduledUntil = t + 0.02; this.gateHigh = true;
    this.scheduleGates();
  }

  sirenStop() {
    if (!this.sirenOn) return;
    this.sirenOn = false;
    const t = this.ctx.currentTime;
    for (const g of [this.sirenGateH, this.sirenGateL]) { g.gain.cancelScheduledValues(t); setT(g.gain, 0, t, 0.05); }
    setT(this.sirenSpH.gain, 0, t, 0.05); setT(this.sirenSpL.gain, 0, t, 0.05);
  }

  private scheduleGates() {
    const now = this.ctx.currentTime;
    const d = SIREN.toneDuration.value, ramp = 0.006;
    while (this.gateScheduledUntil < now + 1.5) {
      const t0 = this.gateScheduledUntil;
      const on = this.gateHigh ? this.sirenGateH.gain : this.sirenGateL.gain;
      const off = this.gateHigh ? this.sirenGateL.gain : this.sirenGateH.gain;
      on.setValueAtTime(0, t0); on.linearRampToValueAtTime(1, t0 + ramp);
      off.setValueAtTime(1, t0); off.linearRampToValueAtTime(0, t0 + ramp);
      this.gateScheduledUntil = t0 + d; this.gateHigh = !this.gateHigh;
    }
  }

  /** 毎フレーム: 経路の計算結果をサイレンに反映 */
  updateSiren(path: PathResult, frameDt: number) {
    if (!this.sirenOn) this.sirenStart(path);
    this.scheduleGates();
    const t = this.ctx.currentTime;
    setT(this.sirenSpH.gain, amp(path.inHigh), t, TC);
    setT(this.sirenSpL.gain, amp(path.inLow), t, TC);
    // 距離に応じて遅延を連続的に変える → ドップラー効果が自然に生じる
    this.delay.delayTime.linearRampToValueAtTime(fin(Math.min(4.9, path.pathLength / SPEED_OF_SOUND), 0.1), t + Math.max(frameDt, 0.01));
    // 回折・遮音が大きいほど倍音（高い成分）が削られる（仮定）
    const fc = Math.max(1100, Math.min(9000, 9000 * Math.pow(10, -(path.occlusionDb * 0.9 + (path.tlDb - 20) * 0.6) / 40)));
    setT(this.sirenLp.frequency, fin(fc, 4000), t, TC);
    // 方向（聴取者の正面が -Z、右が +X）
    const az = path.azimuth;
    setT(this.panner.positionX, Math.sin(az), t, TC);
    setT(this.panner.positionY, 0, t, TC);
    setT(this.panner.positionZ, -Math.cos(az), t, TC);
  }

  async suspend() { this.sirenStop(); this.music.set(0); await this.ctx.suspend(); }
  async resume() { await this.ctx.resume(); }
  silence() {
    const t = this.ctx.currentTime;
    this.sirenStop();
    for (const n of Object.values(this.noise)) setT(n?.gain.gain, 0, t, 0.1);
    setT(this.engGain.gain, 0, t, 0.1); setT(this.motGain.gain, 0, t, 0.1);
    this.music.set(0);
  }
}
