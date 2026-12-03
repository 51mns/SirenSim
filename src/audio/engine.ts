/**
 * Web Audio のグラフ。音圧 [dB] を受け取り、REF_DB を振幅1として出力する（相対レベルはすべて計算値どおり）。
 * サイレンは 960/770Hz の純音なので dB SPL ≒ dB(A)。車内騒音は dB(A) で与え、各音源の
 * 「A特性で聞いた RMS」を起動時に実測して、その値で割って再生音量を決める。
 * サイレン: 960Hz / 770Hz の発振器 → ピー・ポーの切り替え → 方向ごとの音圧 → 遅延（距離に応じて変わる＝ドップラー）
 *          → 倍音のローパス → 立体音響（HRTF）→ 出力
 * 騒音: 生成済みの波形をループ再生し、速度などに合わせて音量を変える。
 */
import { SIREN, SPEED_OF_SOUND } from '../sim/assumptions';
import { makeNoise, analyze, aWeightDb, type NoiseKind } from '../sim/spectra';
import type { BandFractions, NoiseLevels } from '../sim/noise';
import { DEFAULT_FRACTIONS } from '../sim/noise';
import type { PathResult } from '../sim/acoustics';
import type { Surface, ToneStyle } from '../sim/types';
import { toneProfile } from '../sim/sirenTone';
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
  private delay: DelayNode; private delayL: DelayNode; private sirenLp: BiquadFilterNode; private panner: PannerNode;
  /** いちばん強い壁の反射音（別の遅延・方向で鳴らす） */
  private echoSpH: GainNode; private echoSpL: GainNode; private echoDelay: DelayNode; private echoDelayL: DelayNode; private echoLp: BiquadFilterNode; private echoPanner: PannerNode;
  private echoLen = NaN;
  private oscH: OscillatorNode; private oscL: OscillatorNode;
  private tremolo: OscillatorNode; private tremoloAmount: GainNode;
  private modH: GainNode; private modL: GainNode;
  private norm: GainNode; private normE: GainNode;
  private toneStyle: ToneStyle | null = null;
  private gateScheduledUntil = 0; private gateHigh = true; private sirenOn = false;
  private noise: Partial<Record<NoiseKind, { src: AudioBufferSourceNode; gain: GainNode }>> = {};
  private engOsc: OscillatorNode; private engOsc2: OscillatorNode; private engGain: GainNode; private engLp: BiquadFilterNode;
  private motOsc: OscillatorNode; private motGain: GainNode;
  private music: Music;
  fractions: BandFractions = { ...DEFAULT_FRACTIONS, profiles: {} };
  private noiseProfiles: Partial<Record<NoiseKind, number[]>> = {};
  private noiseFractions: Partial<Record<NoiseKind, number>> = {};
  private started = false;
  private limiter: DynamicsCompressorNode;
  private sirenBus: GainNode; private noiseBus: GainNode;
  private monitors: { name: string; node: AnalyserNode; buffer: Float32Array<ArrayBuffer> }[] = [];
  /** 騒音ループの A特性 RMS（線形）。RMS=1 に正規化した波形を A特性で聞いたときの値 */
  private noiseARms: Partial<Record<NoiseKind, number>> = {};
  /** エンジン音: 点火周波数ごとの A特性 RMS と帯域割合（起動時に実測） */
  private engCal: { f: number; aRms: number; band: number; bands: number[] }[] = [];
  /** 起動時に測った値（結果の確認用） */
  calibration: Record<string, { aRelDb: number; bandFractionDb: number }> = {};

  constructor() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // 安全のためのリミッター。既定の音量では普段の車内音で効かないようにしてある（効いたら画面に表示）
    const limiter = ctx.createDynamicsCompressor();
    this.limiter = limiter;
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = 0.003; limiter.release.value = 0.1;
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.master.connect(limiter).connect(ctx.destination);
    this.sirenBus = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.noiseBus = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.sirenBus.connect(this.master); this.noiseBus.connect(this.master);
    for (const [name, bus] of [['siren', this.sirenBus], ['noise', this.noiseBus]] as const) {
      const split = ctx.createChannelSplitter(2); bus.connect(split);
      for (let i = 0; i < 2; i++) {
        const node = ctx.createAnalyser(); node.fftSize = 2048;
        split.connect(node, i);
        this.monitors.push({ name: name + (i ? 'Right' : 'Left'), node, buffer: new Float32Array(node.fftSize) });
      }
    }

    // サイレン
    // RMS-normalized carrier and amplitude modulation are shared by all propagation paths.
    this.tremolo=ctx.createOscillator(); this.tremolo.type='sine'; this.tremolo.frequency.value=SIREN.tremoloHz.value;
    this.tremoloAmount=ctx.createGain(); this.tremoloAmount.gain.value=0;
    this.modH=ctx.createGain(); this.modL=ctx.createGain();
    this.tremolo.connect(this.tremoloAmount); this.tremoloAmount.connect(this.modH.gain); this.tremoloAmount.connect(this.modL.gain);
    this.oscH = ctx.createOscillator(); this.oscH.frequency.value = SIREN.freqHigh.value;
    this.oscL = ctx.createOscillator(); this.oscL.frequency.value = SIREN.freqLow.value;
    this.sirenGateH = ctx.createGain(); this.sirenGateH.gain.value = 0;
    this.sirenGateL = ctx.createGain(); this.sirenGateL.gain.value = 0;
    this.sirenSpH = ctx.createGain(); this.sirenSpH.gain.value = 0;
    this.sirenSpL = ctx.createGain(); this.sirenSpL.gain.value = 0;
    const norm = this.norm = ctx.createGain();
    this.delay = ctx.createDelay(5); this.delayL = ctx.createDelay(5);
    this.sirenLp = ctx.createBiquadFilter(); this.sirenLp.type = 'lowpass'; this.sirenLp.frequency.value = 4000;
    this.panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'linear', rolloffFactor: 0, refDistance: 1, maxDistance: 1e4 });
    this.oscH.connect(this.modH).connect(this.sirenGateH).connect(this.delay).connect(this.sirenSpH).connect(norm);
    this.oscL.connect(this.modL).connect(this.sirenGateL).connect(this.delayL).connect(this.sirenSpL).connect(norm);
    norm.connect(this.sirenLp).connect(this.panner).connect(this.sirenBus);
    // 反射音のチェーン（同じ発振器・同じピーポーの切り替えを共有し、経路長と方向だけが違う）
    this.echoSpH = ctx.createGain(); this.echoSpH.gain.value = 0;
    this.echoSpL = ctx.createGain(); this.echoSpL.gain.value = 0;
    const normE = this.normE = ctx.createGain();
    this.echoDelay = ctx.createDelay(5); this.echoDelayL = ctx.createDelay(5);
    this.echoLp = ctx.createBiquadFilter(); this.echoLp.type = 'lowpass'; this.echoLp.frequency.value = 4000;
    this.echoPanner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'linear', rolloffFactor: 0, refDistance: 1, maxDistance: 1e4 });
    this.sirenGateH.connect(this.echoDelay).connect(this.echoSpH).connect(normE);
    this.sirenGateL.connect(this.echoDelayL).connect(this.echoSpL).connect(normE);
    normE.connect(this.echoLp).connect(this.echoPanner).connect(this.sirenBus);
    this.setToneStyle('modulated');

    // エンジン（点火周波数ののこぎり波＋半分の周波数）
    const eng = engineChain(ctx);
    this.engOsc = eng.o1; this.engOsc2 = eng.o2; this.engLp = eng.lp;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.engLp.connect(this.engGain).connect(this.noiseBus);
    // モーター音
    this.motOsc = ctx.createOscillator(); this.motOsc.type = 'sine';
    this.motGain = ctx.createGain(); this.motGain.gain.value = 0;
    this.motOsc.connect(this.motGain).connect(this.noiseBus);

    this.music = new Music(ctx, this.noiseBus);
  }

  /** 騒音の波形を作ってループ再生を始める（ユーザー操作の後に呼ぶ） */
  async start(surface: Surface) {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.started) { this.selectRoad(surface); return; }
    this.started = true;
    const sr = this.ctx.sampleRate;
    const kinds: NoiseKind[] = ['road', 'roadRough', 'wind', 'ac', 'rain'];
    for (const k of kinds) {
      const nb = makeNoise(k, sr, 4);
      const buf = this.ctx.createBuffer(1, nb.data.length, sr);
      buf.copyToChannel(nb.data as Float32Array<ArrayBuffer>, 0);
      const src = this.ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const gain = this.ctx.createGain(); gain.gain.value = 0;
      src.connect(gain).connect(this.noiseBus); src.start();
      this.noise[k] = { src, gain };
      this.noiseARms[k] = Math.pow(10, nb.aRelDb / 20);
      this.noiseProfiles[k] = nb.bands;
      this.noiseFractions[k] = nb.bandFractionDb;
      if (k === 'wind' || k === 'ac' || k === 'rain') this.fractions.profiles![k] = nb.bands;
      this.calibration[k] = { aRelDb: nb.aRelDb, bandFractionDb: nb.bandFractionDb };
      if (k === 'road' && surface !== 'rough') this.fractions.road = nb.bandFractionDb;
      if (k === 'roadRough' && surface === 'rough') this.fractions.road = nb.bandFractionDb;
      if (k === 'wind') this.fractions.wind = nb.bandFractionDb;
      if (k === 'ac') this.fractions.ac = nb.bandFractionDb;
      if (k === 'rain') this.fractions.rain = nb.bandFractionDb;
    }
    this.tremolo.start(); this.oscH.start(); this.oscL.start(); this.engOsc.start(); this.engOsc2.start(); this.motOsc.start();
    await this.calibrate();
    this.selectRoad(surface);
  }

  private selectRoad(surface: Surface) {
    const k = surface === 'rough' ? 'roadRough' : 'road';
    if (this.noiseProfiles[k]) this.fractions.profiles!.road = this.noiseProfiles[k];
    if (this.noiseFractions[k] !== undefined) this.fractions.road = this.noiseFractions[k]!;
  }

  /** エンジン音と音楽を OfflineAudioContext で鳴らして、A特性 RMS と帯域割合を測る */
  private async calibrate() {
    const sr = this.ctx.sampleRate;
    try {
      // エンジン: 点火周波数ごとに 0.4 秒ずつ
      const fs = [15, 25, 40, 60, 85, 120, 170, 210];
      const seg = 0.4;
      const off = new OfflineAudioContext(1, Math.ceil(sr * seg * fs.length), sr);
      const ch = engineChain(off);
      fs.forEach((f, i) => {
        const t = i * seg;
        ch.o1.frequency.setValueAtTime(f, t); ch.o2.frequency.setValueAtTime(f / 2, t);
        ch.lp.frequency.setValueAtTime(Math.min(900, 200 + f * 2), t);
      });
      ch.lp.connect(off.destination); ch.o1.start(); ch.o2.start();
      const buf = (await off.startRendering()).getChannelData(0);
      this.engCal = fs.map((f, i) => {
        const a = analyze(buf.subarray(Math.floor((i * seg + 0.05) * sr), Math.floor((i + 1) * seg * sr)), sr);
        return { f, aRms: Math.pow(10, (a.rmsDb + a.aRelDb) / 20), band: a.bandFractionDb, bands: a.bands };
      });
      const cruise = this.engCal[3];
      this.fractions.engine = cruise.band;
      this.fractions.engineBands = this.engCal.map(({ f, bands }) => ({ f, bands }));
      this.calibration.engine = { aRelDb: 20 * Math.log10(cruise.aRms), bandFractionDb: cruise.band };
      // 音楽: 6 秒
      const off2 = new OfflineAudioContext(1, Math.ceil(sr * 6), sr);
      const m = new Music(off2, off2.destination);
      m.renderUntil(6);
      const mb = (await off2.startRendering()).getChannelData(0);
      const ma = analyze(mb, sr, Math.floor(sr * 0.2));
      this.music.aRms = Math.pow(10, (ma.rmsDb + ma.aRelDb) / 20);
      this.fractions.music = ma.bandFractionDb;
      this.fractions.profiles!.music = ma.bands;
      this.calibration.music = { aRelDb: ma.rmsDb + ma.aRelDb, bandFractionDb: ma.bandFractionDb };
    } catch (e) {
      console.warn('calibration failed, using defaults', e);
    }
  }

  private engineARms(f: number) {
    const c = this.engCal;
    if (c.length === 0) return 0.3;
    if (f <= c[0].f) return c[0].aRms;
    for (let i = 1; i < c.length; i++) if (f <= c[i].f) {
      const u = (Math.log(f) - Math.log(c[i - 1].f)) / (Math.log(c[i].f) - Math.log(c[i - 1].f));
      return Math.exp(Math.log(c[i - 1].aRms) * (1 - u) + Math.log(c[i].aRms) * u);
    }
    return c[c.length - 1].aRms;
  }

  /** リミッターが音を下げている量 [dB]（0 なら効いていない） */
  get limiterReduction() { return this.limiter.reduction; }

  /** Digital RMS at the output of the spatial renderer, before master gain/compression.
   * These are dBFS-like relative levels, NOT calibrated ear SPL. */
  measurePlayback(frequency: number) {
    const levels: Record<string, number> = {};
    for (const m of this.monitors) {
      m.node.getFloatTimeDomainData(m.buffer);
      const measured = analyze(m.buffer, this.ctx.sampleRate, 0, [frequency,770,960]);
      levels[m.name + 'RmsDbfs'] = measured.rmsDb;
      levels[m.name + 'ADbfs'] = measured.rmsDb + measured.aRelDb;
      for (const [i, label] of ['EffectiveBand','770Band','960Band'].entries()) {
        levels[m.name + label + 'Dbfs'] = measured.rmsDb + measured.aRelDb + measured.bands[i];
      }
    }
    return { audioTime: this.ctx.currentTime, sampleRate: this.ctx.sampleRate, windowSeconds:2048/this.ctx.sampleRate, frequency, limiterReduction: this.limiterReduction, ...levels,
      leftBandSnr:levels.sirenLeftEffectiveBandDbfs-levels.noiseLeftEffectiveBandDbfs,
      rightBandSnr:levels.sirenRightEffectiveBandDbfs-levels.noiseRightEffectiveBandDbfs };
  }

  setVolumeDb(db: number) {
    setT(this.master.gain, Math.pow(10, db / 20), this.ctx.currentTime, 0.05);
  }

  /** 騒音の更新 */
  updateNoise(n: NoiseLevels, surface: Surface, cylinders: number, musicOn: boolean) {
    const t = this.ctx.currentTime;
    // 騒音のレベルは dB(A)。波形の A特性 RMS で割って、A特性で聞いたときにそのレベルになるようにする
    const set = (k: NoiseKind, db: number) => setT(this.noise[k]?.gain.gain, amp(db) / (this.noiseARms[k] ?? 1), t, TC);
    set('road', surface === 'rough' ? -200 : n.road);
    set('roadRough', surface === 'rough' ? n.road : -200);
    set('wind', n.wind); set('ac', n.ac); set('rain', n.rain);
    // エンジン: 起動時に測った A特性 RMS で割る
    if (cylinders > 0 && n.engineOn) {
      const f = (n.rpm / 60) * (cylinders / 2);
      setT(this.engOsc.frequency, f, t, 0.08);
      setT(this.engOsc2.frequency, f / 2, t, 0.08);
      setT(this.engLp.frequency, Math.min(900, 200 + f * 2), t, 0.1);
      setT(this.engGain.gain, amp(n.engine) / this.engineARms(f), t, 0.15);
    } else setT(this.engGain.gain, 0, t, 0.2);
    // モーター音（正弦波 RMS 0.707、A特性の重みは周波数から計算）
    const mf = n.motorFrequency;
    if (n.motor > -150) setT(this.motGain.gain, amp(n.motor) / (0.707 * Math.pow(10, aWeightDb(Math.max(mf, 50)) / 20)), t, TC);
    else setT(this.motGain.gain, 0, t, TC);
    this.music.set(musicOn ? amp(n.music) : 0);
  }

  setMotorSpeed(vKmh: number) {
    setT(this.motOsc.frequency, 200 + vKmh * 30, this.ctx.currentTime, 0.1);
  }

  /** Call between runs / previews, while the gates are silent. */
  setToneStyle(style: ToneStyle) {
    if (this.toneStyle === style) return;
    this.sirenStop(); this.toneStyle=style;
    const p=toneProfile(style), t=this.ctx.currentTime;
    const wave=this.ctx.createPeriodicWave(new Float32Array([0,...p.harmonics]),new Float32Array(p.harmonics.length+1),{disableNormalization:true});
    this.oscH.setPeriodicWave(wave); this.oscL.setPeriodicWave(wave);
    this.norm.gain.setValueAtTime(1/p.harmonicRms,t); this.normE.gain.setValueAtTime(1/p.harmonicRms,t);
    this.modH.gain.setValueAtTime(1/p.modulationRms,t); this.modL.gain.setValueAtTime(1/p.modulationRms,t);
    this.tremoloAmount.gain.setValueAtTime(p.depth/p.modulationRms,t);
  }

  /** サイレンの開始。ピー・ポーの切り替えを先まで予約していく */
  sirenStart(path: PathResult, elapsed = 0) {
    if (this.sirenOn) return;
    this.sirenOn = true;
    const t = this.ctx.currentTime;
    for (const node of [this.delay, this.delayL]) {
      node.delayTime.cancelScheduledValues(t);
      node.delayTime.setValueAtTime(fin(Math.min(4.9, path.pathLength / SPEED_OF_SOUND), 0.1), t);
    }
    for (const node of [this.echoDelay, this.echoDelayL]) {
      node.delayTime.cancelScheduledValues(t);
      node.delayTime.setValueAtTime(fin(Math.min(4.9, (path.reflections[0]?.pathLength ?? path.pathLength) / SPEED_OF_SOUND), 0.1), t);
    }
    const d = SIREN.toneDuration.value;
    const e = Math.max(0, elapsed), high = Math.floor(e / d) % 2 === 0;
    this.sirenGateH.gain.cancelScheduledValues(t); this.sirenGateL.gain.cancelScheduledValues(t);
    this.sirenGateH.gain.setValueAtTime(high ? 1 : 0, t);
    this.sirenGateL.gain.setValueAtTime(high ? 0 : 1, t);
    this.gateScheduledUntil = t + d - e % d; this.gateHigh = !high;
    this.scheduleGates();
  }

  sirenStop() {
    if (!this.sirenOn) return;
    this.sirenOn = false;
    const t = this.ctx.currentTime;
    for (const g of [this.sirenGateH, this.sirenGateL]) { g.gain.cancelScheduledValues(t); setT(g.gain, 0, t, 0.05); }
    setT(this.sirenSpH.gain, 0, t, 0.05); setT(this.sirenSpL.gain, 0, t, 0.05);
    setT(this.echoSpH.gain, 0, t, 0.05); setT(this.echoSpL.gain, 0, t, 0.05);
    this.echoLen = NaN;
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
  updateSiren(path: PathResult, frameDt: number, elapsed = 0) {
    if (!this.sirenOn) this.sirenStart(path, elapsed);
    this.scheduleGates();
    const t = this.ctx.currentTime;
    // 主経路（直接音・回折音＋地面反射）と、2番目以降の反射はまとめて主経路のチェーンで鳴らす。
    // いちばん強い反射だけ、別の遅延と方向で鳴らす（ドップラーの量や来る方向が違うのが聞こえる）
    const echo = path.reflections[0];
    const mainH = path.renderMainInHigh;
    const mainL = path.renderMainInLow;
    setT(this.sirenSpH.gain, amp(mainH), t, TC);
    setT(this.sirenSpL.gain, amp(mainL), t, TC);
    if (echo) {
      const d = fin(Math.min(4.9, echo.pathLength / SPEED_OF_SOUND), 0.1);
      if (!(Math.abs(echo.pathLength - this.echoLen) < 1.5)) {
        // 別の壁に切り替わった: いったん音を絞ってから遅延を跳ばす（ぷつっという音を出さない）
        for (const g of [this.echoSpH.gain, this.echoSpL.gain]) { g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.005); }
        for (const node of [this.echoDelay, this.echoDelayL]) {
          node.delayTime.cancelScheduledValues(t);
          node.delayTime.setValueAtTime(d, t + 0.03);
        }
        this.echoSpH.gain.setTargetAtTime(fin(amp(echo.inHigh)), t + 0.03, TC);
        this.echoSpL.gain.setTargetAtTime(fin(amp(echo.inLow)), t + 0.03, TC);
      } else {
        for (const node of [this.echoDelay, this.echoDelayL]) node.delayTime.linearRampToValueAtTime(d, t + Math.max(frameDt, 0.01));
        setT(this.echoSpH.gain, amp(echo.inHigh), t, TC);
        setT(this.echoSpL.gain, amp(echo.inLow), t, TC);
      }
      this.echoLen = echo.pathLength;
      setT(this.echoPanner.positionX, Math.sin(echo.azimuth), t, TC);
      setT(this.echoPanner.positionY, 0, t, TC);
      setT(this.echoPanner.positionZ, -Math.cos(echo.azimuth), t, TC);
    } else {
      setT(this.echoSpH.gain, 0, t, TC); setT(this.echoSpL.gain, 0, t, TC);
      this.echoLen = NaN;
    }
    // 距離に応じて遅延を連続的に変える → ドップラー効果が自然に生じる
    for (const node of [this.delay, this.delayL]) node.delayTime.linearRampToValueAtTime(fin(Math.min(4.9, path.pathLength / SPEED_OF_SOUND), 0.1), t + Math.max(frameDt, 0.01));
    // 回折・遮音が大きいほど倍音（高い成分）が削られる（仮定）。基本波（960/770Hz）は削らないよう下限 2200Hz
    const fc = Math.max(2200, Math.min(9000, 9000 * Math.pow(10, -(path.occlusionDb * 0.9 + (path.tlDb - 20) * 0.6) / 40)));
    setT(this.sirenLp.frequency, fin(fc, 4000), t, TC);
    setT(this.echoLp.frequency, fin(Math.max(2200, Math.min(9000, 9000 * Math.pow(10, -((path.tlDb - 20) * 0.6) / 40))), 4000), t, TC);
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

/** エンジン音の発振器とフィルター（実際の再生と測定で同じものを使う） */
function engineChain(ctx: BaseAudioContext) {
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
  const o2 = ctx.createOscillator(); o2.type = 'triangle';
  const e2 = ctx.createGain(); e2.gain.value = 0.6;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380; lp.Q.value = 0.9;
  o1.connect(lp); o2.connect(e2).connect(lp);
  return { o1, o2, lp };
}
