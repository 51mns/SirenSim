/**
 * 仮定値（ASSUMED）と出典のある値をここに集める。
 * 実測値が手に入ったら、このファイルの数値を差し替えるだけで全体に反映される。
 * 各値に `source` を付け、"assumed"（仮定）か "reference"（既存研究などの参考値）かを明示する。
 */

export type Source = 'assumed' | 'reference';
export interface Param<T> { value: T; source: Source; note: string }
const A = <T,>(value: T, note: string): Param<T> => ({ value, source: 'assumed', note });
const R = <T,>(value: T, note: string): Param<T> => ({ value, source: 'reference', note });

/** 物理定数 */
export const SPEED_OF_SOUND = 343; // m/s（20℃）

/** 救急車サイレン（初期モデル） */
export const SIREN = {
  speakerCount: R(2, '計画書の初期モデル'),
  speakerHeight: R(0.5, '設置高さ 50cm'),
  speakerSpacing: R(0.3, '設置間隔 30cm（左右に並べる）'),
  speakerForwardOffset: A(2.3, '車両中心から前面スピーカーまでの距離 [m]'),
  freqHigh: R(960, 'ピー音 [Hz]'),
  freqLow: R(770, 'ポー音 [Hz]'),
  toneDuration: A(0.65, 'ピー/ポー各音の長さ [s]'),
  refLevel: R(90, '正面20mでの音圧 [dB SPL]'),
  refDistance: R(20, '基準距離 [m]'),
  /** 単一スピーカーの指向性: D(θ) = -k(1-cosθ)/2 [dB]。正面0dB、真横-k/2、真後ろ-k */
  interferenceFloorDb: A(-15, '2つのスピーカーが打ち消し合う角度での下限（正面比 [dB]）。地面・建物の反射や空気の揺らぎで完全には消えないため'),
  directivityBackLoss: A(14, 'スピーカー単体の真後ろでの減衰 [dB]（ホーン型を想定）'),
  /** 倍音構成（波形）。干渉と遮音は基本波で計算し、倍音はローパスで扱う */
  harmonics: A([1, 0, 0.32, 0, 0.18, 0, 0.1], '奇数倍音を持つ矩形波寄りの波形'),
};

/** 空気吸収: α(f) = a1k * (f/1000)^1.5 [dB/m] */
export const AIR_ABSORPTION_1K = A(0.005, '1kHzの空気吸収 [dB/m]（20℃・湿度70%前後の概略）');

/** 回折（Maekawaの近似） */
export const DIFFRACTION = {
  maxAttenuation: A(24, '1つの角・屋根による回折減衰の上限 [dB]'),
  extraPerBuilding: A(5, '2棟目以降の建物を追加で遮るときの減衰 [dB]'),
};

/** 聴取者（運転席） */
export const LISTENER = {
  earHeight: A(1.2, '運転席の耳の高さ [m]'),
  driverOffset: A(0.35, '車両中心から運転席までの横オフセット（右ハンドル）[m]'),
};

/** 車種ごとの特性。TL は 1kHz での車体遮音量 [dB]、それ以外の周波数は質量則 +6dB/oct で近似 */
export interface CarModel {
  id: string; label: string;
  tl1k: number;            // 窓全閉時の車体遮音 [dB @1kHz]
  roadOffset: number;      // ロードノイズの補正 [dB]
  windOffset: number;      // 風切り音の補正 [dB]
  engineLevel: number;     // エンジン音の基準 [dB SPL @ 2000rpm, 巡航]
  cylinders: number;       // 気筒数（0ならエンジンなし）
  hybrid: boolean;         // 低速巡航でエンジン停止
  motorLevel: number;      // モーター音 [dB SPL @ 50km/h]、0ならなし
}
export const CAR_MODELS: CarModel[] = [
  { id: 'kei', label: '軽自動車', tl1k: 24, roadOffset: 2, windOffset: 2, engineLevel: 60, cylinders: 3, hybrid: false, motorLevel: 0 },
  { id: 'sedan', label: '一般乗用車', tl1k: 28, roadOffset: 0, windOffset: 0, engineLevel: 55, cylinders: 4, hybrid: false, motorLevel: 0 },
  { id: 'luxury', label: '高級セダン', tl1k: 34, roadOffset: -4, windOffset: -4, engineLevel: 49, cylinders: 6, hybrid: false, motorLevel: 0 },
  { id: 'sports', label: 'スポーツカー', tl1k: 27, roadOffset: 2, windOffset: 1, engineLevel: 64, cylinders: 6, hybrid: false, motorLevel: 0 },
  { id: 'hybrid', label: 'ハイブリッド車', tl1k: 29, roadOffset: 0, windOffset: 0, engineLevel: 54, cylinders: 4, hybrid: true, motorLevel: 44 },
  { id: 'ev', label: 'EV', tl1k: 30, roadOffset: 0, windOffset: -1, engineLevel: 0, cylinders: 0, hybrid: false, motorLevel: 46 },
];
export const CAR_MODEL_SOURCE: Source = 'assumed';

/** 窓（運転席側＝右側の窓） */
export const WINDOW = {
  closed: { tlDelta: 0, windAdd: 0, roadAdd: 0 },
  half: { tlDelta: -14, windAdd: 10, roadAdd: 3 },
  open: { tlDelta: -21, windAdd: 15, roadAdd: 5 },
  farSidePenalty: A(5, '窓を開けたとき、音源が左側（窓の反対側）にあるときの追加減衰 [dB]'),
  minTl: A(4, '窓全開でも残る最小遮音 [dB]'),
};

/** 車内騒音（窓全閉、ドライバーの耳での A特性音圧 [dB(A)]）。再生時もA特性で測った音量に合わせる */
export const NOISE = {
  roadAt50: A(62, 'ロードノイズ @50km/h'),
  roadSpeedSlope: A(30, 'ロードノイズの速度依存 [dB/decade]'),
  windAt50: A(52, '風切り音 @50km/h'),
  windSpeedSlope: A(50, '風切り音の速度依存 [dB/decade]'),
  surface: { normal: 0, rough: 4, wet: 5 } as Record<string, number>,
  rainOnRoof: A(57, '雨が車体に当たる音'),
  ac: { off: 0, low: 47, mid: 53, high: 59 } as Record<string, number>,
  music: { off: 0, low: 58, mid: 66, high: 74 } as Record<string, number>,
  /** A特性レベルに対し、臨界帯域（865Hz・約1ERB）に入るレベルの差 [dB]。ブラウザでは実際の音を測った値で上書きされる */
  bandFractionEngine: A(-13, 'エンジン音のうち臨界帯域に入る割合'),
  bandFractionMusic: A(-9, '音楽のうち臨界帯域に入る割合'),
  bandFractionMotor: A(-30, 'モーター音のうち臨界帯域に入る割合'),
};

/** 聴覚：純音が雑音中で検知できるしきい値（臨界帯域内の雑音レベルに対するSN比） */
export const HEARING = {
  detectSnr: A(-4, '臨界帯域ノイズに対する純音の検知しきい値 [dB]（1kHz付近のマスキング実験の目安 約-4dB と一致）'),
  clearSnr: A(6, 'はっきり気づけると見なすSN比 [dB]'),
};

/** 走行 */
export const DRIVING = {
  maxDecel: A(8, '最大減速度 [m/s²]'),
  resumeAccel: A(1.5, 'ブレーキ解除後の加速度 [m/s²]'),
  laneWidth: A(3.25, '車線幅 [m]'),
  sidewalk: A(2.5, '歩道幅 [m]'),
};

/** 救急車の挙動 */
export const AMBULANCE = {
  slowInIntersection: A(0.6, '交差点進入時に速度をこの倍率まで落とす（徐行）'),
  spawnLead: A(18, '救急車が交差点（または自車）に到達する何秒前からサイレンを鳴らすか [s]'),
};
