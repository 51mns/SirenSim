/** 車内騒音のレベル計算（純粋関数） */
import { HEARING, NOISE, WINDOW, type CarModel } from './assumptions';
import type { Settings } from './types';
import { dbSum } from './acoustics';
import { aWeightDb, auditoryPower, profileAt } from './spectra';

export interface NoiseLevels {
  road: number; wind: number; engine: number; motor: number;
  ac: number; music: number; rain: number;
  rpm: number; engineOn: boolean;
  engineFrequency: number; motorFrequency: number;
  /** 速度0付近で道路・風の音をなめらかに消すための係数 */
  speedFade: number;
}

export type NoiseSource = 'road' | 'wind' | 'engine' | 'motor' | 'ac' | 'music' | 'rain';
export type BandFractions = Record<NoiseSource, number> & {
  profiles?: Partial<Record<NoiseSource, number[]>>;
  engineBands?: { f: number; bands: number[] }[];
};

/**
 * A特性レベルに対して、臨界帯域（865Hz・1ERB）に入るレベルの差 [dB]。
 * road/wind/ac/rain は生成している雑音をFFTで測った値（再生開始時にも同じ計算で上書きする）。
 * engine/music はブラウザ内で実際の音を描画して測った値で上書きされる。
 */
export const DEFAULT_FRACTIONS: BandFractions = {
  road: -15.6, wind: -13.7, engine: NOISE.bandFractionEngine.value, motor: NOISE.bandFractionMotor.value,
  ac: -11, music: NOISE.bandFractionMusic.value, rain: -24.1,
};

const OFF = -200;

export function noiseLevels(vKmh: number, accel: number, car: CarModel, st: Settings): NoiseLevels {
  const v = Math.max(vKmh, 0);
  const w = WINDOW[st.window];
  const vEff = Math.max(v, 5);
  const fade = Math.min(1, v / 5);
  const fadeDb = fade > 0 ? 20 * Math.log10(fade) : OFF;
  const surf = NOISE.surface[st.surface] + (st.rain && st.surface !== 'wet' ? 3 : 0);
  const road = NOISE.roadAt50.value + NOISE.roadSpeedSlope.value * Math.log10(vEff / 50) + car.roadOffset + w.roadAdd + surf + fadeDb;
  const wind = NOISE.windAt50.value + NOISE.windSpeedSlope.value * Math.log10(vEff / 50) + car.windOffset + w.windAdd + fadeDb;

  let engineOn = car.cylinders > 0;
  if (car.hybrid && v < 35 && accel < 0.4) engineOn = false;
  const rpm = engineOn ? Math.min(3800, 800 + v * 28 + Math.max(0, accel) * 500) : 0;
  const engine = engineOn
    ? car.engineLevel + 15 * Math.log10(rpm / 2000) + (accel > 0.3 ? 4 : 0) + (st.window === 'closed' ? 0 : 4)
    : OFF;
  const motor = car.motorLevel > 0 && v > 1 ? car.motorLevel + 20 * Math.log10(vEff / 50) + fadeDb : OFF;
  const ac = st.ac === 'off' ? OFF : NOISE.ac[st.ac];
  const music = st.music === 'off' ? OFF : NOISE.music[st.music];
  const rain = st.rain ? NOISE.rainOnRoof.value + (st.window === 'closed' ? 0 : 6) : OFF;
  // Leave music, AC and rain alone; driving noise correction is a separate physical input.
  const corrected = (db: number) => db <= -150 ? OFF : db + st.drivingNoiseDb;
  return { road:corrected(road), wind:corrected(wind), engine:corrected(engine), motor:corrected(motor), ac, music, rain, rpm, engineOn, speedFade: fade,
    engineFrequency: rpm / 60 * car.cylinders / 2, motorFrequency: 200 + v * 30 };
}

/** 全体の車内騒音 [dB(A)] */
export function totalNoise(n: NoiseLevels) {
  return dbSum(n.road, n.wind, n.engine, n.motor, n.ac, n.music, n.rain);
}

/** サイレン周波数付近の実効騒音レベル [dB SPL]（静かな場合は仮の聴覚床を使用） */
export function bandNoise(n: NoiseLevels, fr: BandFractions, center = 865) {
  const sources: NoiseSource[] = ['road', 'wind', 'engine', 'motor', 'ac', 'music', 'rain'];
  return Math.max(HEARING.quietBandFloor.value, dbSum(...sources.map(k => {
    if (n[k] <= -150) return -Infinity;
    let frac = fr.profiles?.[k] ? profileAt(fr.profiles[k]!, center) : fr[k];
    if (k === 'motor') {
      frac = 10 * Math.log10(Math.max(1e-30, auditoryPower(n.motorFrequency, center))) - aWeightDb(n.motorFrequency);
    } else if (k === 'engine' && fr.engineBands?.length) {
      const cs = fr.engineBands;
      const j = cs.findIndex(c => c.f >= n.engineFrequency);
      if (j <= 0) frac = profileAt(cs[j === 0 ? 0 : cs.length-1].bands, center);
      else {
        const a = cs[j-1], b = cs[j], u = (n.engineFrequency-a.f)/(b.f-a.f);
        frac = 10 * Math.log10((1-u)*10**(profileAt(a.bands,center)/10)+u*10**(profileAt(b.bands,center)/10));
      }
    }
    return n[k] + frac;
  })));
}
