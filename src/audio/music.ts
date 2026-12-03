/** 車内で流れる音楽の代わり（簡単なコード進行を合成）。レベルは概算（仮定）。 */
export class Music {
  private out: GainNode;
  private timer: number | null = null;
  private nextT = 0; private step = 0;
  private level = 0;
  constructor(private ctx: AudioContext, dest: AudioNode) {
    this.out = ctx.createGain(); this.out.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5000;
    this.out.connect(lp).connect(dest);
  }
  set(ampl: number) {
    this.level = ampl;
    // 合成した音楽の RMS は約 0.35（概算）なので、その分持ち上げる
    this.out.gain.setTargetAtTime(Number.isFinite(ampl) ? ampl / 0.35 : 0, this.ctx.currentTime, 0.1);
    if (ampl > 0 && this.timer === null) {
      this.nextT = this.ctx.currentTime + 0.05;
      this.timer = window.setInterval(() => this.schedule(), 200);
    } else if (ampl === 0 && this.timer !== null) {
      window.clearInterval(this.timer); this.timer = null;
    }
  }
  private schedule() {
    if (this.level === 0) return;
    const chords = [[60, 64, 67, 72], [55, 59, 62, 67], [57, 60, 64, 69], [53, 57, 60, 65]];
    const beat = 0.5;
    while (this.nextT < this.ctx.currentTime + 0.6) {
      const t = this.nextT;
      const bar = Math.floor(this.step / 8) % 4;
      const ch = chords[bar];
      if (this.step % 8 === 0) for (const m of ch) this.note(m, t, beat * 8, 'triangle', 0.13);
      this.note(ch[0] - 24, t, beat * 0.9, 'sine', 0.35);
      if (this.step % 2 === 0) this.note(ch[(this.step / 2) % 4] + 12, t, beat * 0.8, 'square', 0.05);
      this.kick(t, this.step % 2 === 0 ? 0.5 : 0.2);
      this.nextT += beat; this.step++;
    }
  }
  private note(midi: number, t: number, dur: number, type: OscillatorType, g: number) {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    const e = this.ctx.createGain(); e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(g, t + 0.02); e.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(e).connect(this.out); o.start(t); o.stop(t + dur + 0.05);
  }
  private kick(t: number, g: number) {
    const o = this.ctx.createOscillator(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.15);
    const e = this.ctx.createGain(); e.gain.setValueAtTime(g, t); e.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(e).connect(this.out); o.start(t); o.stop(t + 0.25);
  }
}
