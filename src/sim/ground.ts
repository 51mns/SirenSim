/**
 * 地面（アスファルト）での反射。球面波の反射係数 Q を使う（時間依存 e^{-iωt}）。
 *   p = e^{ikR1}/R1 + Q e^{ikR2}/R2,  Q = Rp + (1 - Rp) F(w)
 *   Rp = (cosθ - β)/(cosθ + β),  F(w) = 1 + i√π w W(w),  w = sqrt(ikR2/2)(cosθ + β)
 * β は地面の規準化アドミタンス（Delany–Bazley モデルで流れ抵抗から求める）。
 * 遠く・低い角度では地面すれすれの音が打ち消し合い（Rp→-1）、近くではほぼ強め合う。
 */
export interface C { re: number; im: number }
export const c = (re: number, im = 0): C => ({ re, im });
export const add = (a: C, b: C): C => ({ re: a.re + b.re, im: a.im + b.im });
export const sub = (a: C, b: C): C => ({ re: a.re - b.re, im: a.im - b.im });
export const mul = (a: C, b: C): C => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
export const div = (a: C, b: C): C => { const d = b.re * b.re + b.im * b.im; return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d }; };
export const cexp = (a: C): C => { const e = Math.exp(a.re); return { re: e * Math.cos(a.im), im: e * Math.sin(a.im) }; };
export const csqrt = (a: C): C => { const r = Math.hypot(a.re, a.im); const re = Math.sqrt((r + a.re) / 2); const im = Math.sign(a.im || 1) * Math.sqrt(Math.max(0, (r - a.re) / 2)); return { re, im }; };
export const abs = (a: C) => Math.hypot(a.re, a.im);
export const scale = (a: C, s: number): C => ({ re: a.re * s, im: a.im * s });

/** Faddeeva 関数 W(z) = e^{-z²} erfc(-iz)（Humlicek 1982 の W4 近似、相対誤差 約1e-4） */
export function faddeeva(z: C): C {
  if (z.im < 0) {
    // W(z) = 2 e^{-z²} - W(-z)
    const wm = faddeeva({ re: -z.re, im: -z.im });
    return sub(scale(cexp({ re: -(z.re * z.re - z.im * z.im), im: -2 * z.re * z.im }), 2), wm);
  }
  const x = z.re, y = z.im;
  const t: C = { re: y, im: -x };
  const s = Math.abs(x) + y;
  if (s >= 15) return div(scale(t, 0.5641896), add(c(0.5), mul(t, t)));
  if (s >= 5.5) {
    const u = mul(t, t);
    return div(mul(t, add(c(1.410474), scale(u, 0.5641896))), add(c(0.75), mul(u, add(c(3), u))));
  }
  if (y >= 0.195 * Math.abs(x) - 0.176) {
    const num = add(c(16.4955), mul(t, add(c(20.20933), mul(t, add(c(11.96482), mul(t, add(c(3.778987), scale(t, 0.5642236))))))));
    const den = add(c(16.4955), mul(t, add(c(38.82363), mul(t, add(c(39.27121), mul(t, add(c(21.69274), mul(t, add(c(6.699398), t)))))))));
    return div(num, den);
  }
  // 実軸に近い領域: べき級数 W(z) = Σ (iz)^n / Γ(n/2+1)（|z|<5.5 なので倍精度で十分収束する）
  const iz: C = { re: -y, im: x };
  let term: C = c(1), sum: C = c(1);
  let gPrev = 1, gCur = Math.sqrt(Math.PI) / 2; // Γ(n/2+1) の n=0, 1
  let pw: C = c(1);
  for (let n = 1; n < 220; n++) {
    pw = mul(pw, iz);
    const g = n === 1 ? gCur : (n % 2 === 0 ? (gPrev = gPrev * (n / 2)) : (gCur = gCur * (n / 2)));
    term = scale(pw, 1 / g);
    sum = add(sum, term);
    if (n > 40 && abs(term) < 1e-14 * abs(sum)) break;
  }
  return sum;
}

/** Delany–Bazley: 流れ抵抗 σ [kPa·s/m²] から規準化インピーダンス Z（e^{-iωt}） */
export function delanyBazley(f: number, sigmaKPa: number): C {
  const X = f / sigmaKPa;
  return { re: 1 + 9.08 * Math.pow(X, -0.75), im: 11.9 * Math.pow(X, -0.73) };
}

/** 球面波の反射係数 Q。R2: 鏡像からの距離、cosT: (zs+zr)/R2、k: 波数、beta: 規準化アドミタンス */
export function sphericalQ(k: number, R2: number, cosT: number, beta: C): C {
  const cb = add(c(cosT), beta);
  const Rp = div(sub(c(cosT), beta), cb);
  const w = mul(csqrt({ re: 0, im: (k * R2) / 2 }), cb);
  const F = add(c(1), mul(mul({ re: 0, im: Math.sqrt(Math.PI) }, w), faddeeva(w)));
  return add(Rp, mul(sub(c(1), Rp), F));
}
