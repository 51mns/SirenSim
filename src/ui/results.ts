/** 結果画面: 俯瞰マップ（音の経路）と時系列グラフ（サイレン vs 車内騒音） */
import type { Course } from '../sim/course';
import { ownLaneX, roadHalfWidth } from '../sim/course';
import { HEARING, CAR_MODELS } from '../sim/assumptions';
import { interpolateFrame, type EventResult, type Frame, type RunLog } from '../sim/run';
import { DIRECTION_LABEL, ENV_LABEL } from '../sim/types';

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const fmt = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !isFinite(x) ? '—' : x.toFixed(d));

export function eventSummary(e: EventResult): { label: string; value: string; tone?: 'bad' | 'good' }[] {
  const rows: { label: string; value: string; tone?: 'bad' | 'good' }[] = [];
  rows.push({ label: '救急車の接近方向', value: DIRECTION_LABEL[e.dir] });
  const relative = (t: number) => !e.passOccurred ? `${fmt(t-e.tStart)} 秒（出現から）` : t <= e.tCenter ? `${fmt(e.tCenter-t)} 秒前` : `通過の ${fmt(t-e.tCenter)} 秒後`;
  rows.push({
    label: '検知候補（推定）',
    value: e.tDetect === null ? 'モデルの検知条件に未到達' : relative(e.tDetect),
    tone: e.tDetect === null ? 'bad' : undefined,
  });
  rows.push({
    label: '最初のブレーキ',
    value: e.tBrake === null ? (e.preBraking ? '出現前から制動中' : '新規操作なし') : `${relative(e.tBrake)}（救急車まで ${fmt(e.distAtBrake, 0)} m）`,
    tone: e.tBrake === null ? 'bad' : undefined,
  });
  if (e.tBrake !== null && e.tDetect !== null) rows.push({ label: '推定検知候補と操作の時間差', value: `${fmt(e.tBrake - e.tDetect)} 秒` });
  if (e.condAtBrake) rows.push({ label: 'ブレーキ時の道路', value: `片側${e.condAtBrake.lanes}車線・${ENV_LABEL[e.condAtBrake.env]}` });
  if (e.stopMargin !== null) {
    const v = e.speedAtPass ?? 0;
    const stopped = v < 3;
    const pos = e.stopMargin >= 0 ? `停止線の ${fmt(e.stopMargin)} m 手前` : `停止線を ${fmt(-e.stopMargin)} m 超えていた`;
    rows.push({
      label: '救急車が交差点の中心を通ったとき',
      value: stopped ? `${pos}で停止` : `${pos}（${fmt(v, 0)} km/h で走行中）`,
      tone: stopped && e.stopMargin >= 0 && !e.contact ? 'good' : 'bad',
    });
  } else if (e.speedAtPass !== null) rows.push({ label: e.dir === 'behind' ? '追い越されたときの速度' : 'すれ違ったときの速度', value: `${fmt(e.speedAtPass, 0)} km/h` });
  if (!e.passOccurred) rows.push({label:'通過',value:'記録中に通過を確認できず'});
  if (e.contact) rows.push({ label: '接触', value: 'あり（軌跡が重なった）', tone: 'bad' });
  return rows;
}

/** 聞こえにくかった理由を、数値から短く説明する */
export function explain(log: RunLog, e: EventResult): string {
  const win = log.frames.filter((f) => f.ambIdx === e.index && f.path && Number.isFinite(f.siren) && (!e.passOccurred || f.t <= e.tCenter));
  if (win.length === 0) return '';
  const ref = e.tBrake ?? e.tDetect ?? e.tCenter;
  const before = win.filter((f) => f.t <= ref);
  const pick = before.length ? before : win;
  const f = pick[Math.max(0, pick.length - Math.ceil(pick.length * 0.25))];
  const p = f.path!;
  const parts: string[] = [];
  const car = CAR_MODELS.find((c) => c.id === log.settings.carId)!;
  if (p.occlusionDb > 3) parts.push(`建物に遮られ、回り込んだ音は約${fmt(p.occlusionDb, 0)} dB弱まっていました`);
  const refl = (p.reflections ?? [])[0];
  if (refl && Math.max(refl.inHigh, refl.inLow) > Math.max(p.mainInHigh ?? -Infinity, p.mainInLow ?? -Infinity) - 3)
    parts.push('建物の壁で反射した音も、直接届く音と同じくらいの大きさで届いていました');
  parts.push(`${car.label}の車体${log.settings.window === 'closed' ? 'と閉じた窓' : ''}で約${fmt(p.tlDb, 0)} dB遮られていました`);
  parts.push(`耳元のサイレンは約${fmt(f.siren, 0)} dB、同じ周波数帯の車内騒音は約${fmt(f.noiseBand, 0)} dBでした`);
  if (p.directDistance > 0) parts.push(`（救急車まで約${fmt(p.directDistance, 0)} m）`);
  return parts.join('。').replace('。（', '（') + '。';
}

/** 時系列グラフ */
export function drawGraph(cv: HTMLCanvasElement, log: RunLog, e: EventResult, compare: RunLog | null) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d')!; g.scale(dpr, dpr);
  const pad = { l: 42, r: 10, t: 14, b: 40 };
  const t0 = e.tStart, t1 = Math.min(e.tEnd, log.frames[log.frames.length - 1].t);
  const frames = log.frames.filter((f) => f.t >= t0 && f.t <= t1);
  const values = [...frames, ...(compare?.frames.filter(f=>f.t>=t0&&f.t<=t1) ?? [])].flatMap(f=>[f.siren,f.noiseBand,f.noiseBand+HEARING.detectSnr.value]).filter(Number.isFinite);
  const lo = Math.min(20, Math.floor(Math.min(...values,20)/10)*10), hi = Math.max(80,Math.ceil(Math.max(...values,80)/10)*10);
  const X = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const Y = (db: number) => pad.t + (1 - (Math.max(lo, Math.min(hi, db)) - lo) / (hi - lo)) * (H - pad.t - pad.b - 18);
  const txt = css('--text'), muted = css('--muted'), grid = css('--grid');
  g.font = '11px system-ui, sans-serif';
  // 目盛り
  g.strokeStyle = grid; g.fillStyle = muted; g.lineWidth = 1;
  for (let db = lo; db <= hi; db += 10) {
    g.beginPath(); g.moveTo(pad.l, Y(db)); g.lineTo(W - pad.r, Y(db)); g.stroke();
    g.fillText(`${db}`, 8, Y(db) + 4);
  }
  g.fillText('dB', 8, pad.t - 2);
  const tickStep = (t1 - t0) > 20 ? 5 : 2;
  for (let s = Math.ceil((t0 - e.tCenter) / tickStep) * tickStep; s <= t1 - e.tCenter; s += tickStep) {
    const x = X(e.tCenter + s); g.fillText(`${s > 0 ? '+' : ''}${s}s`, x - 10, H - 6);
  }
  const line = (fs: Frame[], val: (f: Frame) => number, color: string, width = 2, dash: number[] = []) => {
    g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath();
    let started = false;
    for (const f of fs) { const v = val(f); if (!isFinite(v)) { started = false; continue; } const x = X(f.t), y = Y(v); if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y); }
    g.stroke(); g.setLineDash([]);
  };
  line(frames, (f) => f.noiseBand, muted, 2);
  line(frames, (f) => f.noiseBand + HEARING.detectSnr.value, muted, 1, [4, 4]);
  if (compare) {
    const cf = compare.frames.filter(f => f.t >= t0 && f.t <= t1);
    line(cf, f => f.siren, css('--accent2'), 2, [6,3]);
    line(cf, f => f.noiseBand + HEARING.detectSnr.value, css('--accent2'), 1, [2,4]);
  }
  line(frames, (f) => f.siren, css('--siren'), 2.5);
  // ブレーキ入力（下の帯）
  const by = H - pad.b - 14;
  g.fillStyle = css('--brake');
  for (const f of frames) if (f.brake > 0) { const x = X(f.t); g.fillRect(x, by + 12 - f.brake * 12, 2, f.brake * 12); }
  g.fillStyle = muted; g.fillText('ブレーキ', pad.l + 2, by + 26);
  // 印
  const mark = (t: number | null, color: string, label: string, row: number) => {
    if (t === null || t < t0 || t > t1) return;
    const x = X(t); g.strokeStyle = color; g.lineWidth = 1.5; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, by + 12); g.stroke(); g.setLineDash([]);
    g.fillStyle = color; const w = g.measureText(label).width;
    g.fillText(label, Math.min(W - pad.r - w, Math.max(pad.l, x - w / 2)), pad.t + 10 + row * 13);
  };
  mark(e.tDetect, css('--detect'), '検知候補（推定）', 0);
  mark(e.tBrake, css('--brake'), 'ブレーキ', 1);
  if (e.passOccurred) mark(e.tCenter, txt, e.dir === 'left' || e.dir === 'right' ? '交差点通過' : e.dir === 'behind' ? '追い越し' : 'すれ違い', 2);
}

/** 俯瞰マップ。時刻 t の音の経路を色分けして描く */
export function drawMap(cv: HTMLCanvasElement, course: Course, log: RunLog, e: EventResult, t: number) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d')!; g.scale(dpr, dpr);
  const inter = course.intersections[e.index];
  const f = interpolateFrame(log.frames, t);
  // 表示範囲: 交差点を中心に、自車と救急車が入るように
  const cx = 0, cy = inter.y;
  let span = 90;
  if (f.amb) span = Math.max(span, Math.abs(f.amb.x - cx) * 2 + 30, Math.abs(f.amb.y - cy) * 2 + 30);
  span = Math.max(span, Math.abs(f.y - cy) * 2 + 30);
  span = Math.min(span, 600);
  const s = Math.min(W, H) / span;
  const P = (x: number, y: number) => [W / 2 + (x - cx) * s, H / 2 - (y - cy) * s] as const;
  g.fillStyle = css('--map-ground'); g.fillRect(0, 0, W, H);
  // 道路
  g.fillStyle = css('--map-road');
  const yA = cy - span, yB = cy + span;
  g.beginPath();
  for (let y = yA; y <= yB; y += 2) { const [x, py] = P(-roadHalfWidth(course, y), y); if (y === yA) g.moveTo(x, py); else g.lineTo(x, py); }
  for (let y = yB; y >= yA; y -= 2) { const [x, py] = P(roadHalfWidth(course, y), y); g.lineTo(x, py); }
  g.fill();
  for (const it of course.intersections) {
    const [x0, y0] = P(-1000, it.y + it.halfWidth); const [x1, y1] = P(1000, it.y - it.halfWidth);
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  // 建物
  g.fillStyle = css('--map-building'); g.strokeStyle = css('--map-building-edge'); g.lineWidth = 1;
  for (const b of course.buildings) {
    if (b.y1 < yA || b.y0 > yB) continue;
    const [x0, y0] = P(b.x0, b.y1); const [x1, y1] = P(b.x1, b.y0);
    g.fillRect(x0, y0, x1 - x0, y1 - y0); g.strokeRect(x0, y0, x1 - x0, y1 - y0);
  }
  // 軌跡
  const trail = (pts: [number, number][], color: string) => {
    g.strokeStyle = color; g.lineWidth = 2; g.globalAlpha = 0.5; g.beginPath();
    pts.forEach(([x, y], i) => { const [px, py] = P(x, y); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); });
    g.stroke(); g.globalAlpha = 1;
  };
  const win = log.frames.filter((fr) => fr.t >= e.tStart && fr.t <= e.tEnd);
  trail(win.map((fr) => [ownLaneX(), fr.y]), css('--own'));
  trail(win.filter((fr) => fr.amb).map((fr) => [fr.amb!.x, fr.amb!.y]), css('--siren'));
  // 音の経路
  if (f.amb && f.path) {
    const p = f.path;
    const L = P(ownLaneX() + 0.35, f.y);
    const S = P(f.amb.x + f.amb.hx * 2.3, f.amb.y + f.amb.hy * 2.3);
    // 壁での反射（強いほど太く濃く）。主経路より下に描く
    const strongest = Math.max(p.inHigh, p.inLow);
    for (const r of p.reflections ?? []) {
      const rel = Math.max(r.inHigh, r.inLow) - strongest; // 0 に近いほど強い
      if (rel < -25) continue;
      const R = P(r.point.x, r.point.y);
      g.strokeStyle = css('--path-reflected'); g.globalAlpha = Math.max(0.3, 1 + rel / 25); g.lineWidth = Math.max(1, 2.5 + rel / 10);
      g.beginPath(); g.moveTo(...S); g.lineTo(...R); g.lineTo(...L); g.stroke();
      g.fillStyle = css('--path-reflected'); g.beginPath(); g.arc(R[0], R[1], 3, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
    }
    g.lineWidth = 3;
    if (p.kind === 'direct') {
      g.strokeStyle = css('--path-direct'); g.beginPath(); g.moveTo(...S); g.lineTo(...L); g.stroke();
    } else {
      g.strokeStyle = css('--path-blocked'); g.setLineDash([6, 5]); g.lineWidth = 2;
      g.beginPath(); g.moveTo(...S); g.lineTo(...L); g.stroke(); g.setLineDash([]);
      if (p.corner) {
        const C = P(p.corner.x, p.corner.y);
        g.strokeStyle = css('--path-diffracted'); g.lineWidth = 3;
        g.beginPath(); g.moveTo(...S); g.lineTo(...C); g.lineTo(...L); g.stroke();
        g.fillStyle = css('--path-diffracted'); g.beginPath(); g.arc(C[0], C[1], 4, 0, Math.PI * 2); g.fill();
      }
    }
  }
  // 車
  const car = (x: number, y: number, hx: number, hy: number, color: string) => {
    const [px, py] = P(x, y);
    g.save(); g.translate(px, py); g.rotate(Math.atan2(hx, hy));
    g.fillStyle = color; g.fillRect(-0.9 * s, -2.3 * s, 1.8 * s, 4.6 * s); g.restore();
  };
  car(ownLaneX(), f.y, 0, 1, css('--own'));
  if (f.amb) car(f.amb.x, f.amb.y, f.amb.hx, f.amb.hy, css('--siren'));
  // 数値
  g.fillStyle = css('--text'); g.font = '12px system-ui, sans-serif';
  const sec = t - e.tCenter;
  g.fillText(`${sec >= 0 ? '+' : ''}${sec.toFixed(1)} 秒  自車 ${(f.v * 3.6).toFixed(0)} km/h  ブレーキ ${(f.brake * 100).toFixed(0)}%`, 8, 16);
  if (f.path) {
    const nr = f.path.reflections?.length ?? 0;
    const reflShare = nr ? 10 * Math.log10(f.path.reflections.reduce((s, r) => s + 10 ** (Math.max(r.inHigh, r.inLow) / 10), 0)) - Math.max(f.path.inHigh,f.path.inLow) : -Infinity;
    g.fillText(`サイレン ${f.siren.toFixed(0)} dB / 騒音(同帯域) ${f.noiseBand.toFixed(0)} dB / 遮蔽 ${f.path.occlusionDb.toFixed(0)} dB`
      + (nr ? ` / 反射 ${nr}本（全体との差 ${reflShare.toFixed(0)} dB）` : ''), 8, 32);
  }
}

