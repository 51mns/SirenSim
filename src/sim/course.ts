import { makeRng } from './rng';
import { DRIVING, AMBULANCE } from './assumptions';
import type { Direction, Env, Settings } from './types';

export interface Segment { y0: number; y1: number; lanes: 1 | 2; env: Env }
/** 建物の平面形状（軸平行の矩形）と高さ。h は軒（ビルは屋上）の高さ、roof は切妻屋根の棟までの高さ */
export interface Building {
  x0: number; x1: number; y0: number; y1: number; h: number;
  kind: 'house' | 'office'; roof: number;
  /** 切妻屋根の棟の向き（x: 棟が x 方向） */
  ridge: 'x' | 'y';
}
export interface AmbulanceEvent {
  dir: Direction;
  speed: number;        // m/s（巡航）
  behindOffset?: number; // keep rear approach behind the nominal listener at spawn
  tCenter: number;      // 交差点中心（対向・後方は自車の予定位置）を通る時刻 [s]
  tStart: number;       // サイレンが鳴り始める時刻
  tEnd: number;         // 消える時刻
  /** 時刻→経路上の位置（中心からの距離 s、負なら手前）の表 */
  table: { t0: number; dt: number; s: Float32Array };
}
export interface Intersection {
  y: number;
  /** 交差道路の片側の車線数（交差点ごとに 1 か 2） */
  lanes: 1 | 2;
  /** 交差道路の片側幅（中央線から車道端まで）[m] */
  halfWidth: number;
  event: AmbulanceEvent | null;
}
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

  // 交差点の位置（間隔は 100〜200 m）
  const intersections: Intersection[] = [];
  const lw = DRIVING.laneWidth.value;
  let y = 140;
  for (let i = 0; i < st.intersections; i++) {
    const lanes: 1 | 2 = rng.chance(0.5) ? 1 : 2;
    intersections.push({ y, lanes, halfWidth: lanes * lw, event: null });
    y += rng.range(100, 200);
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

  // 救急車イベント。接近方向は4方向を順番に混ぜて使い、同じコースで偏らないようにする
  const dirs: Direction[] = ['left', 'right', 'oncoming', 'behind'];
  let bag: Direction[] = [];
  const nextDir = (): Direction => {
    if (st.direction !== 'random') return st.direction;
    if (bag.length === 0) {
      bag = dirs.slice();
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
    }
    return bag[bag.length - 1];
  };
  const useDir = () => { if (st.direction === 'random') bag.pop(); };
  let lastEnd = -Infinity;
  const eventIdx: number[] = [];
  for (let i = 0; i < intersections.length; i++) {
    const inter = intersections[i];
    const stopY = inter.y - inter.halfWidth - 3;
    const tReach = stopY / vOwn;
    const want = st.mixEmpty ? rng.chance(0.75) : true;
    const dir = nextDir();
    const lead = AMBULANCE.spawnLead.value;
    let tCenter: number;
    if (dir === 'left' || dir === 'right') tCenter = tReach + rng.range(-0.5, 2.5);
    else tCenter = inter.y / vOwn + rng.range(-2, 2);
    const tStart = Math.max(1.5, tCenter - lead);
    if (!want || tStart < lastEnd + 2) continue;
    const ev = makeEvent(dir, st.ambulanceSpeedKmh / 3.6, tCenter, tStart);
    placeBehind(ev, inter.y, vOwn);
    useDir();
    inter.event = ev;
    lastEnd = ev.tEnd;
    eventIdx.push(i);
  }
  // 救急車が1台も来ないコースにはしない
  if (eventIdx.length === 0) {
    const inter = intersections[Math.min(1, intersections.length - 1)];
    const dir = nextDir();
    const tReach = (inter.y - inter.halfWidth - 3) / vOwn;
    const tCenter = dir === 'left' || dir === 'right' ? tReach + 1 : inter.y / vOwn;
    inter.event = makeEvent(dir, st.ambulanceSpeedKmh / 3.6, tCenter, Math.max(1.5, tCenter - AMBULANCE.spawnLead.value));
    placeBehind(inter.event, inter.y, vOwn);
  }
  return course;
}

function placeBehind(ev: AmbulanceEvent, interY: number, ownSpeed: number) {
  if (ev.dir === 'behind') ev.behindOffset = Math.min(0, ownSpeed * ev.tStart - 20 - interY - eventS(ev, ev.tStart));
}
/** Shift an unstarted event without changing its physical trajectory or seeded timing offset. */
export function shiftEvent(ev: AmbulanceEvent, dt: number) {
  ev.tStart += dt; ev.tCenter += dt; ev.tEnd += dt; ev.table.t0 += dt;
}
function makeEvent(dir: Direction, speed: number, tCenter: number, tStart: number): AmbulanceEvent {
  const crossing = dir === 'left' || dir === 'right';
  const slow = crossing ? AMBULANCE.slowInIntersection.value : 1;
  const tEnd = tCenter + (crossing ? 8 : 6);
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
      const y = inter.y + s + (ev.behindOffset ?? 0);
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

/**
 * 建物を並べる。寸法は日本の市街地のおおよその値（仮定）:
 * - 住宅: 敷地の間口 9〜13 m、建物の幅 7〜10 m、奥行き 7〜10 m、2階建てで軒 5.5〜6.5 m、棟まで +1.5〜2.5 m、道路から 1.5〜4 m 下がる
 * - ビル: 間口 12〜28 m、奥行き 12〜22 m、高さは階数×3.4 m（多くは5〜11階で約18〜38 m、ときどき3〜4階）、道路から 0.5〜2 m
 * 本線の両側に加えて、交差道路の両側にも交差点から 160 m まで並べる。
 */
function generateBuildings(course: Course, rng: ReturnType<typeof makeRng>): Building[] {
  const out: Building[] = [];
  const sw = DRIVING.sidewalk.value;

  /** 道路に面した1棟ぶんの寸法 */
  const lot = (env: Env) => {
    if (env === 'city') {
      const floors = rng.chance(0.2) ? Math.floor(rng.range(3, 5)) : Math.floor(rng.range(5, 12));
      const lotW = rng.range(12, 28);
      return { lotW, w: lotW - rng.range(0, 1.2), depth: rng.range(12, 22), setback: rng.range(0.5, 2),
        h: floors * 3.4 + 0.6, roof: 0, kind: 'office' as const };
    }
    const lotW = rng.range(9, 13);
    return { lotW, w: Math.min(lotW - 1.5, rng.range(7, 10)), depth: rng.range(7, 10), setback: rng.range(1.5, 4),
      h: rng.range(5.5, 6.5), roof: rng.range(1.5, 2.5), kind: 'house' as const };
  };

  // 本線の両側
  const edgeOf = (i: Intersection) => [i.y - i.halfWidth - sw - 0.5, i.y + i.halfWidth + sw + 0.5];
  for (const side of [-1, 1] as const) {
    let y = -120;
    while (y < course.length + 220) {
      const env = segmentAt(course, y).env;
      if (env === 'none') { y += 6; continue; }
      const L = lot(env);
      let y0 = y, y1 = y + L.lotW;
      // 交差点にかからないように切る
      const inter = course.intersections.find((i) => { const [e0, e1] = edgeOf(i); return y1 > e0 && y0 < e1; });
      if (inter) {
        const [e0, e1] = edgeOf(inter);
        if (y0 < e0 && e0 - y0 > 6) y1 = e0;
        else { y = e1; continue; }
      }
      // 区間の途中で環境が変わったら、そこで止める
      if (segmentAt(course, y1).env !== env) y1 = Math.min(y1, segmentAt(course, y0).y1);
      const lotLen = y1 - y0;
      const bw = Math.min(L.w, lotLen - (L.kind === 'house' ? 1.2 : 0));
      if (bw >= 5) {
        let maxW = 0;
        for (let yy = y0; yy <= y1; yy += 2) maxW = Math.max(maxW, roadHalfWidth(course, yy));
        const near = maxW + sw + L.setback;
        // 住宅は敷地の中で少しずらす。交差点の角の建物は角に寄せる
        const atCorner = inter !== undefined;
        const by0 = L.kind === 'house' && !atCorner ? y0 + (lotLen - bw) / 2 : (atCorner ? y1 - bw : y0);
        const b: Building = { x0: 0, x1: 0, y0: by0, y1: by0 + bw, h: L.h, roof: L.roof, kind: L.kind,
          ridge: bw >= L.depth ? 'y' : 'x' };
        if (side > 0) { b.x0 = near; b.x1 = near + L.depth; } else { b.x0 = -near - L.depth; b.x1 = -near; }
        out.push(b);
      }
      y = y1;
    }
  }

  // 交差道路の両側
  const mainRow = out.slice();
  for (const it of course.intersections) {
    const env = segmentAt(course, it.y).env;
    if (env === 'none') continue;
    for (const qx of [-1, 1] as const) for (const qy of [-1, 1] as const) {
      const yEdge = it.y + qy * (it.halfWidth + sw);
      // 角にある本線側の建物より外から並べる
      let xStart = roadHalfWidth(course, it.y) + sw + 2;
      for (const b of mainRow) {
        const xs = qx > 0 ? b.x1 : -b.x0;
        if (qx > 0 ? b.x0 <= 0 : b.x1 >= 0) continue;
        const yMid = (b.y0 + b.y1) / 2;
        if (qy * (yMid - it.y) <= 0 || Math.abs(yMid - it.y) > it.halfWidth + sw + 32) continue;
        xStart = Math.max(xStart, xs);
      }
      let x = xStart + rng.range(0.5, 2.5);
      while (x < 160) {
        const L = lot(env);
        const bw = L.w;
        const bx0 = L.kind === 'house' ? x + (L.lotW - bw) / 2 : x;
        const nearY = yEdge + qy * L.setback, farY = nearY + qy * L.depth;
        const b: Building = {
          x0: qx > 0 ? bx0 : -(bx0 + bw), x1: qx > 0 ? bx0 + bw : -bx0,
          y0: Math.min(nearY, farY), y1: Math.max(nearY, farY), h: L.h, roof: L.roof, kind: L.kind,
          ridge: bw >= L.depth ? 'x' : 'y',
        };
        // 隣の交差点の建物と重ならないようにする
        if (!out.some((o) => o.x0 < b.x1 && o.x1 > b.x0 && o.y0 < b.y1 && o.y1 > b.y0)) out.push(b);
        x += L.lotW;
      }
    }
  }
  return out;
}
