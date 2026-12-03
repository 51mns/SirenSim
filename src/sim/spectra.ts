/**
 * 騒音の波形をあらかじめ生成する（純粋なJS、Web Audioに依存しない）。
 * 生成した波形の RMS を 1 に揃え、臨界帯域（約860Hz、1ERB）に入る割合を実測しておく。
 */
import { makeRng } from './rng';

export interface NoiseBuffer { data: Float32Array; bandFractionDb: number }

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

function measureBand(d: Float32Array, sr: number) {
  const f0 = 865, erb = 24.7 * (4.37 * (f0 / 1000) + 1);
  const bp = biquad('bp', f0, f0 / erb, sr);
  let s = 0, n = 0;
  for (let i = 0; i < d.length; i++) { const y = bp(d[i]); if (i > sr * 0.1) { s += y * y; n++; } }
  return 10 * Math.log10(s / n);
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
  const rng = makeRng(seed + kind.length * 101);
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
  return { data: looped, bandFractionDb: measureBand(looped, sr) };
}
