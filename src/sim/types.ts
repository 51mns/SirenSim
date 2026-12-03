export type Env = 'none' | 'residential' | 'city';
export type Direction = 'left' | 'right' | 'oncoming' | 'behind';
export type WindowState = 'closed' | 'half' | 'open';
export type Surface = 'normal' | 'rough' | 'wet';
export type Level = 'off' | 'low' | 'mid' | 'high';

export interface Settings {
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
}

export const DEFAULT_SETTINGS: Settings = {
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
};

export const DIRECTION_LABEL: Record<Direction, string> = {
  left: '左方向', right: '右方向', oncoming: '対向車線', behind: '後方',
};
export const ENV_LABEL: Record<Env, string> = {
  none: '建物なし', residential: '住宅街', city: 'ビル街',
};
