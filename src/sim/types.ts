export type Env = 'none' | 'residential' | 'city';
export type Direction = 'left' | 'right' | 'oncoming' | 'behind';
export type WindowState = 'closed' | 'half' | 'open';
export type Surface = 'normal' | 'rough' | 'wet';
export type Level = 'off' | 'low' | 'mid' | 'high';

export type ToneStyle = 'classic' | 'modulated';
export interface AcousticSettings {
  sirenLevelDb: number;       // modeled active-tone SPL at 20 m, 1.5 m height
  drivingNoiseDb: number;     // relative correction to road/wind/engine/motor only
  insulationDb: number;       // correction to nominal closed-window TL at 1 kHz
  insulationSlope: number;    // dB/octave
  toneStyle: ToneStyle;
}
export const ACOUSTIC_PRESETS = {
  standard: {sirenLevelDb:100,drivingNoiseDb:-5,insulationDb:0,insulationSlope:6,toneStyle:'modulated'},
  legacy: {sirenLevelDb:90,drivingNoiseDb:0,insulationDb:0,insulationSlope:6,toneStyle:'classic'},
  quiet: {sirenLevelDb:100,drivingNoiseDb:-15,insulationDb:0,insulationSlope:6,toneStyle:'modulated'},
} satisfies Record<string, AcousticSettings>;
export interface Settings extends AcousticSettings {
  seed: number;
  carId: string;
  ownSpeedKmh: number;
  ambulanceSpeedKmh: number;
  window: WindowState;
  direction: Direction | 'random';
  envMode: Env | 'mixed';
  lanesMode: 1 | 2 | 'mixed';
  surface: Surface;
  rain: boolean;
  music: Level;
  ac: Level;
  intersections: number;
  mixEmpty: boolean;
  alignEvents: boolean; // optional controlled encounter scheduling
}

export const DEFAULT_SETTINGS: Settings = {
  ...ACOUSTIC_PRESETS.standard,
  seed: 12345,
  carId: 'sedan',
  ownSpeedKmh: 40,
  ambulanceSpeedKmh: 40,
  window: 'closed',
  direction: 'random',
  envMode: 'mixed',
  lanesMode: 'mixed',
  surface: 'normal',
  rain: false,
  music: 'off',
  ac: 'off',
  intersections: 8,
  mixEmpty: true,
  alignEvents: false,
};

export const DIRECTION_LABEL: Record<Direction, string> = {
  left: '左方向', right: '右方向', oncoming: '対向車線', behind: '後方',
};
export const ENV_LABEL: Record<Env, string> = {
  none: '建物なし', residential: '住宅街', city: 'ビル街',
};

/** Validate both share URLs and local storage. Unknown keys and invalid enums are ignored. */
export function normalizeSettings(input: unknown, fallback: Settings = DEFAULT_SETTINGS): Settings {
  const x = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const num = (v: unknown, d: number, lo: number, hi: number, step = 1) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v / step) * step)) : d;
  const choice = <T,>(v: unknown, options: readonly T[], d: T): T => options.includes(v as T) ? v as T : d;
  const bool = (v: unknown, d: boolean) => typeof v === 'boolean' ? v : d;
  return {
    seed: num(x.seed, fallback.seed, 0, 4294967295),
    carId: choice(x.carId, ['kei','sedan','luxury','sports','hybrid','ev'], fallback.carId),
    ownSpeedKmh: num(x.ownSpeedKmh, fallback.ownSpeedKmh, 20, 60, 5),
    ambulanceSpeedKmh: num(x.ambulanceSpeedKmh, fallback.ambulanceSpeedKmh, 20, 80, 5),
    window: choice(x.window, ['closed','half','open'] as const, fallback.window),
    direction: choice(x.direction, ['random','left','right','oncoming','behind'] as const, fallback.direction),
    envMode: choice(x.envMode, ['mixed','none','residential','city'] as const, fallback.envMode),
    lanesMode: choice(x.lanesMode, [1,2,'mixed'] as const, fallback.lanesMode),
    surface: choice(x.surface, ['normal','rough','wet'] as const, fallback.surface),
    rain: bool(x.rain, fallback.rain),
    music: choice(x.music, ['off','low','mid','high'] as const, fallback.music),
    ac: choice(x.ac, ['off','low','mid','high'] as const, fallback.ac),
    intersections: choice(x.intersections, [5,8,12], fallback.intersections),
    mixEmpty: bool(x.mixEmpty, fallback.mixEmpty),
    alignEvents: bool(x.alignEvents, fallback.alignEvents),
    sirenLevelDb: num(x.sirenLevelDb, fallback.sirenLevelDb, 90, 110),
    drivingNoiseDb: num(x.drivingNoiseDb, fallback.drivingNoiseDb, -20, 10),
    insulationDb: num(x.insulationDb, fallback.insulationDb, -15, 10),
    insulationSlope: num(x.insulationSlope, fallback.insulationSlope, 0, 12),
    toneStyle: choice(x.toneStyle, ['classic','modulated'] as const, fallback.toneStyle),
  };
}
