/**
 * 騒音の波形をあらかじめ生成する（純粋なJS、Web Audioに依存しない）。
 * 生成した波形の RMS を 1 に揃え、A特性で聞いた大きさと、臨界帯域（865Hz中心、1ERB）に入る割合を
 * FFT で実測しておく。車内騒音のレベル（NOISE の値）は dB(A) として扱い、この実測値で再生音量と
 * マスキングの計算をそろえる。
 */
import { makeRng } from './rng';

export interface NoiseBuffer {
  data: Float32Array;
  /** A特性の音圧レベル − RMS（重みなし）[dB] */
  aRelDb: number;
  /** 臨界帯域（865Hz, 1ERB）のエネルギー − A特性レベル [dB]。dB(A) で与えた騒音から帯域レベルを出すのに使う */
  bandFractionDb: number;
  bands: number[]; // unweighted auditory-band power relative to A-weighted power
}

/** A特性の重み [dB]（IEC 61672） */
export function aWeightDb(f: number) {
  const f2 = f * f;
  const r = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return 20 * Math.log10(r) + 2.0;
}
export const BAND_CENTER = 865;
export const erb = (f: number) => 24.7 * (4.37 * f / 1000 + 1);
export const BAND_ERB = erb(BAND_CENTER); // legacy analysis, retained for old tests
// Approximate fourth-order gammatone power response (one ERB), sampled on a frequency grid.
// Wide enough for Doppler shifts at the supported road speeds.
export const BAND_CENTERS = Array.from({ length: 25 }, (_, i) => 640 + i * 20);
export function auditoryPower(f: number, center: number) {
  return (1 + ((f - center) / (1.019 * erb(center))) ** 2) ** -4;
}
export function profileAt(profile: number[], center: number) {
  const x = Math.max(0, Math.min(BAND_CENTERS.length - 1, (center - BAND_CENTERS[0]) / 20));
  const i = Math.floor(x), j = Math.min(i + 1, profile.length - 1), u = x - i;
  return 10 * Math.log10(Math.max(1e-30, (1-u) * 10 ** (profile[i] / 10) + u * 10 ** (profile[j] / 10)));
}

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, h = len >> 1;
    for (let k = 0; k < h; k++) {
      const wr = Math.cos(a * k), wi = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + h;
        const vr = re[j] * wr - im[j] * wi, vi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - vr; im[j] = im[i] - vi; re[i] += vr; im[i] += vi;
      }
    }
  }
}

/** 波形を FFT して、RMS・A特性レベル・臨界帯域レベルを求める（すべて重みなし RMS=1 に対する dB） */
export function analyze(d: Float32Array, sr: number, start = 0) {
  let N = 1; while (N * 2 <= d.length - start && N < 1 << 17) N *= 2;
  const re = new Float64Array(N), im = new Float64Array(N);
  let ms = 0;
  for (let i = 0; i < N; i++) { const v = d[start + i]; ms += v * v; re[i] = v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); }
  fft(re, im);
  let tot = 0, ta = 0, band = 0;
  const bands = BAND_CENTERS.map(() => 0);
  for (let i = 1; i < N / 2; i++) {
    const f = (i * sr) / N, p = re[i] * re[i] + im[i] * im[i];
    tot += p; ta += p * 10 ** (aWeightDb(f) / 10);
    if (Math.abs(f - BAND_CENTER) < BAND_ERB / 2) band += p;
    for (let j = 0; j < bands.length; j++) bands[j] += p * auditoryPower(f, BAND_CENTERS[j]);
  }
  const rmsDb = 10 * Math.log10(ms / N || 1e-30);
  const aRelDb = 10 * Math.log10((ta || 1e-30) / (tot || 1e-30));
  const bandRelDb = 10 * Math.log10((band || 1e-30) / (tot || 1e-30));
  return { rmsDb, aRelDb, bandRelDb, bandFractionDb: bandRelDb - aRelDb,
    bands: bands.map(p => 10 * Math.log10(Math.max(1e-30, p / (ta || 1e-30)))) };
}

/** 2次のバイクアッド（RBJ）。type: lp | hp | bp */
function biquad(type: 'lp' | 'hp' | 'bp', f0: number, q: number, sr: number) {
  const w = (2 * Math.PI * f0) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  let b0: number, b1: number, b2: number;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else { b0 = al; b1 = 0; b2 = -al; }
  const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x: number) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y; return y;
  };
}

function normalize(d: Float32Array) {
  let s = 0; for (const v of d) s += v * v;
  const rms = Math.sqrt(s / d.length) || 1;
  for (let i = 0; i < d.length; i++) d[i] /= rms;
}

/** ループのつなぎ目を目立たなくするため、末尾を先頭にクロスフェードする */
function loopify(d: Float32Array, sr: number) {
  const n = Math.floor(sr * 0.1);
  const out = new Float32Array(d.length - n);
  out.set(d.subarray(0, out.length));
  for (let i = 0; i < n; i++) {
    const u = i / n;
    out[i] = d[out.length + i] * (1 - u) + d[i] * u;
  }
  return out;
}

export type NoiseKind = 'road' | 'roadRough' | 'wind' | 'ac' | 'rain';

export function makeNoise(kind: NoiseKind, sr: number, seconds = 4, seed = 7): NoiseBuffer {
  const rng = makeRng(seed + (['road', 'roadRough', 'wind', 'ac', 'rain'].indexOf(kind) + 1) * 101);
  const n = Math.floor(sr * seconds);
  const d = new Float32Array(n);
  // ピンクノイズ（Paul Kellet）
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  const pink = () => {
    const w = rng.next() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const o = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926; return o;
  };
  const white = () => rng.next() * 2 - 1;
  let chain: ((x: number) => number)[] = [];
  let src: () => number = pink;
  switch (kind) {
    case 'road': chain = [biquad('lp', 500, 0.7, sr), biquad('lp', 900, 0.7, sr), biquad('hp', 40, 0.7, sr)]; break;
    case 'roadRough': chain = [biquad('lp', 900, 0.7, sr), biquad('hp', 50, 0.7, sr)]; break;
    case 'wind': src = white; chain = [biquad('hp', 400, 0.7, sr), biquad('lp', 3500, 0.7, sr), biquad('lp', 5000, 0.5, sr)]; break;
    case 'ac': chain = [biquad('bp', 420, 0.8, sr), biquad('lp', 2500, 0.7, sr)]; break;
    case 'rain': src = white; chain = [biquad('hp', 1200, 0.7, sr), biquad('lp', 7000, 0.7, sr)]; break;
  }
  for (let i = 0; i < n; i++) {
    let x = src();
    if (kind === 'rain' && rng.next() < 0.004) x += (rng.next() * 2 - 1) * 8; // 雨粒
    for (const f of chain) x = f(x);
    d[i] = x;
  }
  const looped = loopify(d, sr);
  normalize(looped);
  const an = analyze(looped, sr);
  return { data: looped, aRelDb: an.aRelDb, bandFractionDb: an.bandFractionDb, bands: an.bands };
}
