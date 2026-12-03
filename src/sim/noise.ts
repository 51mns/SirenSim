/** 車内騒音のレベル計算（純粋関数） */
import { NOISE, WINDOW, type CarModel } from './assumptions';
import type { Settings } from './types';
import { dbSum } from './acoustics';

export interface NoiseLevels {
  road: number; wind: number; engine: number; motor: number;
  ac: number; music: number; rain: number;
  rpm: number; engineOn: boolean;
  /** 速度0付近で道路・風の音をなめらかに消すための係数 */
  speedFade: number;
}

export interface BandFractions { road: number; wind: number; engine: number; motor: number; ac: number; music: number; rain: number }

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
  return { road, wind, engine, motor, ac, music, rain, rpm, engineOn, speedFade: fade };
}

/** 全体の車内騒音 [dB SPL] */
export function totalNoise(n: NoiseLevels) {
  return dbSum(n.road, n.wind, n.engine, n.motor, n.ac, n.music, n.rain);
}

/** サイレン周波数付近の臨界帯域に入る騒音レベル [dB SPL]（マスキングの目安） */
export function bandNoise(n: NoiseLevels, fr: BandFractions) {
  return dbSum(n.road + fr.road, n.wind + fr.wind, n.engine + fr.engine, n.motor + fr.motor,
    n.ac + fr.ac, n.music + fr.music, n.rain + fr.rain);
}
