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
  toneDuration: R(0.65, 'ピー/ポー各音の長さ [s]。東京消防庁 消防科学研究所報30号（1993）'),
  refLevel: R(90, '旧計算の基準音圧 [dB SPL]（前端から20m、高さ1.5m。走行設定で90〜110dBに変更可能）'),
  refDistance: R(20, '基準距離 [m]'),
  /** 単一スピーカーの指向性: D(θ) = -k(1-cosθ)/2 [dB]。正面0dB、真横-k/2、真後ろ-k */
  interferenceFloorDb: A(-20, '2つのスピーカーが打ち消し合う角度での下限（正面比 [dB]）。車体による散乱や空気の揺らぎの分。地面と建物の壁の反射は別に計算する'),
  refMicHeight: R(1.5, '1992年の東京消防庁実測のマイク高さ [m]。現行告示の1m/C特性による適合試験とは別の基準'),
  directivityBackLoss: R(22, 'スピーカー単体の真後ろでの減衰 [dB]。真横で-11dB（Maddern・Privopoulos・Howard 2011, 無響室での救急車スピーカーの測定）'),
  /** 倍音構成（波形）。干渉と遮音は基本波で計算し、倍音はローパスで扱う */
  harmonics: A([1, 0, 0.32, 0, 0.18, 0, 0.1], '旧合成音の奇数倍音（仮定）'),
  modulatedHarmonics: A([1, 0.40, 0.30, 0.16, 0.12, 0.08, 0.05], '新合成音の偶数・奇数倍音。実測資料に基づく構造だが係数は仮定'),
  tremoloHz: R(10, '東京消防庁 消防科学研究所報30号（1993）の規定トレモロ周波数 [Hz]'),
  tremoloDepth: A(0.35, '新合成音の振幅変調度。実測未校正'),
};

/** 空気吸収: α(f) = a1k * (f/1000)^1.5 [dB/m] */
export const AIR_ABSORPTION_1K = A(0.005, '1kHzの空気吸収 [dB/m]（20℃・湿度70%前後の概略）');

/** 地面（アスファルト）。Delany–Bazley モデルの流れ抵抗。1kHz で規準化アドミタンス |β|≈0.007 になり、
 *  米国標準局の舗装面の実測（NBSIR 78-1541: 封かんアスファルトで β≈0.007）と一致する */
export const GROUND = {
  flowResistivity: R(20000, 'アスファルトの流れ抵抗 [kPa·s/m²]（実測 β≈0.007 と一致する値）'),
};

/** 建物の外壁での鏡面反射。反射した音のエネルギー = (1-吸音率)(1-散乱係数) */
export const FACADE = {
  officeAbsorption: R(0.03, 'ビルの外壁（コンクリート・ガラス）の吸音率 @1kHz（建材の吸音率表: コンクリート0.02〜0.03、窓ガラス0.03）'),
  houseAbsorption: R(0.05, '住宅の外壁（モルタル・サイディング・窓）の吸音率 @1kHz（表: 左官0.03、木板0.09 の間）'),
  officeScattering: A(0.3, 'ビルの外壁で鏡面方向から外れて散らばる割合（窓枠・柱の凹凸）'),
  houseScattering: A(0.5, '住宅の外壁で散らばる割合。凹凸10〜20cmの外壁では250〜500Hz以上で散乱が主になる（Heutschi 2010）'),
};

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
  { id: 'kei', label: '軽自動車', tl1k: 29, roadOffset: 2, windOffset: 2, engineLevel: 60, cylinders: 3, hybrid: false, motorLevel: 0 },
  { id: 'sedan', label: '一般乗用車', tl1k: 30, roadOffset: 0, windOffset: 0, engineLevel: 55, cylinders: 4, hybrid: false, motorLevel: 0 },
  { id: 'luxury', label: '高級セダン', tl1k: 32, roadOffset: -4, windOffset: -4, engineLevel: 49, cylinders: 6, hybrid: false, motorLevel: 0 },
  { id: 'sports', label: 'スポーツカー', tl1k: 29, roadOffset: 2, windOffset: 1, engineLevel: 64, cylinders: 6, hybrid: false, motorLevel: 0 },
  { id: 'hybrid', label: 'ハイブリッド車', tl1k: 30, roadOffset: 0, windOffset: 0, engineLevel: 54, cylinders: 4, hybrid: true, motorLevel: 44 },
  { id: 'ev', label: 'EV', tl1k: 31, roadOffset: 0, windOffset: -1, engineLevel: 0, cylinders: 0, hybrid: false, motorLevel: 46 },
];
export const CAR_MODEL_SOURCE: Source = 'assumed';
/**
 * 車体の遮音の根拠:
 * - 米国運輸省 Volpe センター（Rapoza・Raslear・Rickley 1999, DOT/FRA/ORD-99/10）: 小型〜大型・ミニバン7台の
 *   車外→車内の挿入損失は 25〜35 dB(A)、車種による差は小さい。窓を開けると 5〜15 dB 下がる。
 * - Howard ら 2011（Acoustics Australia 39(2)）: 窓を閉めた乗用車で 1kHz 以上は 30dB 超、周波数とともに約20dB/decade で増える。
 * これに合わせ、一般乗用車を 1kHz で 30dB、周波数特性を +6dB/oct（= 20dB/decade）とした。
 * 車種ごとの差（±1〜2dB）は文献に数値がないため仮定（高級車・EVは遮音ガラスなどで少し高め、軽・スポーツは少し低め）。
 */
export const CAR_TL_REFERENCE = R('25〜35 dB(A)', '米国運輸省 Volpe（1999）7車種の実測。窓開けで5〜15dB低下');

/** 窓（運転席側＝右側の窓） */
export const WINDOW = {
  closed: { tlDelta: 0, windAdd: 0, roadAdd: 0 },
  half: { tlDelta: -7, windAdd: 10, roadAdd: 4 },
  open: { tlDelta: -13, windAdd: 16, roadAdd: 7 },
  /** 窓を開けたときの遮音の低下（Volpe 1999: 5〜15dB）。半開・全開の割り振りは仮定 */
  openNoiseRef: R('+8 dB(A)', '窓を開けると車内騒音が上がる量。市街地走行で窓閉58→窓開66 dB(A)（Howard ら 2011）。風切り・ロードノイズの増分をこれに合わせた'),
  openRef: R('-7 / -13 dB', '窓を開けると遮音が5〜15dB下がる（Volpe 1999）。半開-7、全開-13とした'),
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
  quietBandFloor: A(10, '静かな環境での検知計算に用いる実効帯域床 [dB SPL]。聴力の個人差は未校正'),
  evidenceSeconds: A(0.20, '検知候補に必要な連続時間 [s]（仮定。人間の認識を保証しない）'),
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
