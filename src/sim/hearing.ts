/** Approximate audibility: model the emitted tone and propagation time, not the maximum of two hypothetical tones. */
import { SIREN, SPEED_OF_SOUND } from './assumptions';
import { dbSum, type PathResult } from './acoustics';
import { bandNoise, type BandFractions, type NoiseLevels } from './noise';
import { toneProfile } from './sirenTone';
import type { ToneStyle } from './types';

export function receivedTone(elapsed: number, length: number): 'high' | 'low' | null {
  const emissionTime = elapsed - length / SPEED_OF_SOUND;
  if (emissionTime < 0) return null;
  return Math.floor(emissionTime / SIREN.toneDuration.value) % 2 === 0 ? 'high' : 'low';
}
export function dopplerFrequency(f: number, length: number, previousLength: number, dt: number) {
  if (!(dt > 0) || !Number.isFinite(previousLength)) return f;
  // Reject abrupt path switches rather than treating them as a physical velocity.
  const radial = (length - previousLength) / dt;
  return Math.abs(radial) <= 45 ? f * (1 - radial / SPEED_OF_SOUND) : f;
}
export function estimateHearing(path: PathResult, elapsed: number, n: NoiseLevels, fractions: BandFractions,
    previous?: PathResult | null, dt = 0, style: ToneStyle = 'classic') {
  let fh = dopplerFrequency(SIREN.freqHigh.value, path.pathLength, previous?.pathLength ?? NaN, dt);
  let fl = dopplerFrequency(SIREN.freqLow.value, path.pathLength, previous?.pathLength ?? NaN, dt);
  const mainTone = receivedTone(elapsed, path.pathLength);
  const echo = path.reflections[0];
  const echoTone = echo ? receivedTone(elapsed, echo.pathLength) : null;
  const prevEcho = previous?.reflections[0];
  if (echo && prevEcho && Math.hypot(echo.point.x-prevEcho.point.x,echo.point.y-prevEcho.point.y) < 2) {
    if (echoTone === 'high' && (mainTone !== 'high' || echo.inHigh > path.renderMainInHigh)) fh = dopplerFrequency(SIREN.freqHigh.value,echo.pathLength,prevEcho.pathLength,dt);
    if (echoTone === 'low' && (mainTone !== 'low' || echo.inLow > path.renderMainInLow)) fl = dopplerFrequency(SIREN.freqLow.value,echo.pathLength,prevEcho.pathLength,dt);
  }
  // Same two-path approximation as the renderer. The physical estimate is an energy
  // sum; actual coherent playback may differ and is recorded separately.
  const bandOffset = toneProfile(style).fundamentalBandDb; // long-term fundamental/sideband energy; higher harmonics not used for detection
  const high = dbSum(mainTone === 'high' ? path.renderMainInHigh : -Infinity, echoTone === 'high' ? echo!.inHigh : -Infinity) + bandOffset;
  const low = dbSum(mainTone === 'low' ? path.renderMainInLow : -Infinity, echoTone === 'low' ? echo!.inLow : -Infinity) + bandOffset;
  const nh = bandNoise(n, fractions, fh), nl = bandNoise(n, fractions, fl);
  const hSnr = high - nh, lSnr = low - nl;
  const useHigh = hSnr >= lSnr;
  return { high, low, noiseHigh: nh, noiseLow: nl, frequency: useHigh ? fh : fl,
    siren: useHigh ? high : low, noise: useHigh ? nh : nl, snr: Math.max(hSnr,lSnr) };
}
/** Confirmation time, not the first isolated threshold crossing. */
export function sustainedDetection(frames: { t: number; snr: number }[], threshold: number, seconds: number) {
  let start: number | null = null, previous: number | null = null;
  for (const f of frames) {
    if (previous !== null && f.t - previous > 0.1) start = null;
    previous = f.t;
    if (f.snr < threshold || !Number.isFinite(f.snr)) { start = null; continue; }
    if (start === null) start = f.t;
    if (f.t - start + 1e-8 >= seconds) return f.t;
  }
  return null;
}
