import { makeRng } from './rng';
import { DRIVING, AMBULANCE } from './assumptions';
import type { Direction, Env, Settings } from './types';

export interface Segment { y0: number; y1: number; lanes: 1 | 2; env: Env }
/** 建物の平面形状（軸平行の矩形）と高さ */
export interface Building { x0: number; x1: number; y0: number; y1: number; h: number }
export interface AmbulanceEvent {
  dir: Direction;
  speed: number;        // m/s（巡航）
  tCenter: number;      // 交差点中心（対向・後方は自車の予定位置）を通る時刻 [s]
  tStart: number;       // サイレンが鳴り始める時刻
  tEnd: number;         // 消える時刻
  /** 時刻→経路上の位置（中心からの距離 s、負なら手前）の表 */
  table: { t0: number; dt: number; s: Float32Array };
}
export interface Intersection { y: number; halfWidth: number; event: AmbulanceEvent | null }
export interface Course {
  seed: number;
  length: number;
  segments: Segment[];
  buildings: Building[];
  intersections: Intersection[];
}

const TAPER = 20; // 車線数が変わるときに幅を徐々に変える区間長 [m]

export function generateCourse(st: Settings): Course {
  const rng = makeRng(st.seed);
  const vOwn = st.ownSpeedKmh / 3.6;

  // 交差点の位置
  const intersections: Intersection[] = [];
  let y = 170;
  for (let i = 0; i < st.intersections; i++) {
    intersections.push({ y, halfWidth: DRIVING.crossRoadHalfWidth.value, event: null });
    y += rng.range(150, 240);
  }
  const length = intersections[intersections.length - 1].y + 70;

  // 道路条件の区間（走りながら連続的に変わる）
  const segments: Segment[] = [];
  let s0 = -120;
  const envs: Env[] = ['none', 'residential', 'city'];
  while (s0 < length + 200) {
    const len = rng.range(70, 170);
    const lanes: 1 | 2 = st.lanesMode === 'mixed' ? (rng.chance(0.5) ? 1 : 2) : st.lanesMode;
    const env: Env = st.envMode === 'mixed' ? rng.pick(envs) : st.envMode;
    segments.push({ y0: s0, y1: s0 + len, lanes, env });
    s0 += len;
  }

  const course: Course = { seed: st.seed, length, segments, buildings: [], intersections };
  course.buildings = generateBuildings(course, rng);

  // 救急車イベント
  const dirs: Direction[] = ['left', 'right', 'oncoming', 'behind'];
  let lastEnd = -Infinity;
  const eventIdx: number[] = [];
  for (let i = 0; i < intersections.length; i++) {
    const inter = intersections[i];
    const stopY = inter.y - inter.halfWidth - 3;
    const tReach = stopY / vOwn;
    const want = st.mixEmpty ? rng.chance(0.65) : true;
    const dir: Direction = st.direction === 'random' ? rng.pick(dirs) : st.direction;
    const lead = AMBULANCE.spawnLead.value;
    let tCenter: number;
    if (dir === 'left' || dir === 'right') tCenter = tReach + rng.range(-0.5, 2.5);
    else tCenter = inter.y / vOwn + rng.range(-2, 2);
    const tStart = Math.max(1.5, tCenter - lead);
    if (!want || tStart < lastEnd + 3) continue;
    const ev = makeEvent(dir, st.ambulanceSpeedKmh / 3.6, tCenter, tStart);
    inter.event = ev;
    lastEnd = ev.tEnd;
    eventIdx.push(i);
  }
  // 救急車が1台も来ないコースにはしない
  if (eventIdx.length === 0) {
    const inter = intersections[Math.min(1, intersections.length - 1)];
    const dir: Direction = st.direction === 'random' ? rng.pick(dirs) : st.direction;
    const tReach = (inter.y - inter.halfWidth - 3) / vOwn;
    const tCenter = dir === 'left' || dir === 'right' ? tReach + 1 : inter.y / vOwn;
    inter.event = makeEvent(dir, st.ambulanceSpeedKmh / 3.6, tCenter, Math.max(1.5, tCenter - AMBULANCE.spawnLead.value));
  }
  return course;
}

function makeEvent(dir: Direction, speed: number, tCenter: number, tStart: number): AmbulanceEvent {
  const crossing = dir === 'left' || dir === 'right';
  const slow = crossing ? AMBULANCE.slowInIntersection.value : 1;
  const tEnd = tCenter + (crossing ? 10 : 8);
  // v(s): 交差点の中心付近で減速するなめらかな速度分布
  const v = (s: number) => speed * (1 - (1 - slow) * Math.exp(-((s / 22) ** 2)));
  const dt = 0.05;
  const n = Math.ceil((tEnd - tStart) / dt) + 1;
  const s = new Float32Array(n);
  const iC = Math.round((tCenter - tStart) / dt);
  s[Math.max(0, Math.min(n - 1, iC))] = 0;
  for (let i = iC + 1; i < n; i++) s[i] = s[i - 1] + v(s[i - 1]) * dt;
  for (let i = iC - 1; i >= 0; i--) s[i] = s[i + 1] - v(s[i + 1]) * dt;
  return { dir, speed, tCenter, tStart, tEnd, table: { t0: tStart, dt, s } };
}

/** 経路上の位置 s（交差点中心からの距離）を時刻 t で求める */
export function eventS(ev: AmbulanceEvent, t: number): number {
  const { t0, dt, s } = ev.table;
  const f = (t - t0) / dt;
  const i = Math.max(0, Math.min(s.length - 2, Math.floor(f)));
  const u = Math.max(0, Math.min(1, f - i));
  return s[i] * (1 - u) + s[i + 1] * u;
}

/** 救急車の2D位置と向き（単位ベクトル） */
export function ambulancePose(inter: Intersection, ev: AmbulanceEvent, t: number, course: Course) {
  const s = eventS(ev, t);
  const lw = DRIVING.laneWidth.value;
  switch (ev.dir) {
    case 'left': // 左から右へ（+x）。左側通行なので y は交差点中心より奥側
      return { x: s, y: inter.y + lw / 2, hx: 1, hy: 0 };
    case 'right':
      return { x: -s, y: inter.y - lw / 2, hx: -1, hy: 0 };
    case 'oncoming': {
      const y = inter.y - s;
      return { x: roadOncomingX(course, y), y, hx: 0, hy: -1 };
    }
    case 'behind': {
      const y = inter.y + s;
      return { x: roadOncomingX(course, y), y, hx: 0, hy: 1 };
    }
  }
}

/** 中央線のすぐ右（対向側の内側車線）の x */
function roadOncomingX(_c: Course, _y: number) {
  return DRIVING.laneWidth.value / 2;
}

/** 自車が走る車線の x（中央線のすぐ左） */
export function ownLaneX() {
  return -DRIVING.laneWidth.value / 2;
}

export function segmentAt(course: Course, y: number): Segment {
  const segs = course.segments;
  for (const s of segs) if (y >= s.y0 && y < s.y1) return s;
  return y < segs[0].y0 ? segs[0] : segs[segs.length - 1];
}

/** 片側の車道幅（中央線から車道端まで）。車線数の切り替わりは TAPER m かけて連続的に変える */
export function roadHalfWidth(course: Course, y: number): number {
  const lw = DRIVING.laneWidth.value;
  const seg = segmentAt(course, y);
  const w = seg.lanes * lw;
  const idx = course.segments.indexOf(seg);
  const prev = course.segments[idx - 1];
  if (prev && y - seg.y0 < TAPER) {
    const u = (y - seg.y0) / TAPER;
    const k = u * u * (3 - 2 * u);
    return prev.lanes * lw * (1 - k) + w * k;
  }
  return w;
}

function generateBuildings(course: Course, rng: ReturnType<typeof makeRng>): Building[] {
  const out: Building[] = [];
  const sw = DRIVING.sidewalk.value;
  const nearInter = (y0: number, y1: number) => course.intersections.some(
    (i) => y1 > i.y - i.halfWidth - sw - 0.5 && y0 < i.y + i.halfWidth + sw + 0.5);
  for (const side of [-1, 1] as const) {
    let y = -120;
    while (y < course.length + 220) {
      const env = segmentAt(course, y).env;
      if (env === 'none') { y += 6; continue; }
      const city = env === 'city';
      const width = city ? rng.range(14, 30) : rng.range(8, 12);
      const gap = city ? rng.range(0, 1.5) : rng.range(1.5, 4);
      let y0 = y, y1 = y + width;
      // 交差点にかからないように切る
      const inter = course.intersections.find(
        (i) => y1 > i.y - i.halfWidth - sw - 0.5 && y0 < i.y + i.halfWidth + sw + 0.5);
      if (inter) {
        const edge0 = inter.y - inter.halfWidth - sw - 0.5;
        const edge1 = inter.y + inter.halfWidth + sw + 0.5;
        if (y0 < edge0 && edge0 - y0 > 4) y1 = edge0;
        else { y = edge1; continue; }
      }
      // 区間の途中で環境が変わったら、そこで止める
      const endEnv = segmentAt(course, y1).env;
      if (endEnv !== env) { const seg = segmentAt(course, y0); y1 = Math.min(y1, seg.y1); }
      if (y1 - y0 >= 4 && !nearInter(y0, y1)) {
        let maxW = 0;
        for (let yy = y0; yy <= y1; yy += 2) maxW = Math.max(maxW, roadHalfWidth(course, yy));
        const setback = city ? rng.range(0.3, 1.2) : rng.range(1, 2.5);
        const depth = city ? rng.range(15, 26) : rng.range(8, 11);
        const near = maxW + sw + setback;
        const h = city ? rng.range(14, 42) : rng.range(6, 9);
        if (side > 0) out.push({ x0: near, x1: near + depth, y0, y1, h });
        else out.push({ x0: -near - depth, x1: -near, y0, y1, h });
      }
      y = y1 + gap;
    }
  }
  return out;
}
