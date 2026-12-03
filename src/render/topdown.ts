/** WebGL が使えない環境向けの代替表示（上から見た2D）。走行と音の計算は3D表示と同じ。 */
import { roadHalfWidth, type Course } from '../sim/course';
import { DRIVING } from '../sim/assumptions';
import type { Pose } from '../sim/acoustics';

export class TopDownScene {
  private g: CanvasRenderingContext2D;
  constructor(private canvas: HTMLCanvasElement, private course: Course) {
    this.g = canvas.getContext('2d')!;
    this.resize();
  }
  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = this.canvas.clientWidth * dpr; this.canvas.height = this.canvas.clientHeight * dpr;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  render(ownX: number, ownY: number, amb: Pose | null, t: number) {
    const g = this.g, c = this.course;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const s = Math.max(2.2, Math.min(W, H) / 110);
    const P = (x: number, y: number) => [W / 2 + (x - 0) * s, H * 0.72 - (y - ownY) * s] as const;
    g.fillStyle = '#7f946c'; g.fillRect(0, 0, W, H);
    const yA = ownY - H * 0.3 / s - 10, yB = ownY + H * 0.75 / s + 10;
    const sw = DRIVING.sidewalk.value;
    // 歩道と車道
    const band = (off: number, color: string) => {
      g.fillStyle = color; g.beginPath();
      for (let y = yA; y <= yB; y += 2) { const [x, py] = P(-roadHalfWidth(c, y) - off, y); if (y === yA) g.moveTo(x, py); else g.lineTo(x, py); }
      for (let y = yB; y >= yA; y -= 2) { const [x, py] = P(roadHalfWidth(c, y) + off, y); g.lineTo(x, py); }
      g.fill();
    };
    band(sw, '#a9a49a'); band(0, '#55585c');
    for (const it of c.intersections) {
      if (it.y < yA - 20 || it.y > yB + 20) continue;
      const [x0, y0] = P(-1000, it.y + it.halfWidth); const [x1, y1] = P(1000, it.y - it.halfWidth);
      g.fillStyle = '#55585c'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
      const hw = roadHalfWidth(c, it.y);
      const [sx0, sy] = P(-hw, it.y - it.halfWidth - 3); const [sx1] = P(0, 0);
      g.fillStyle = '#f2f2f2'; g.fillRect(sx0, sy - 0.45 * s, sx1 - sx0, 0.45 * s);
      // 交差道路の区画線（片側2車線なら車線境界も）
      g.strokeStyle = '#f2f2f2'; g.lineWidth = Math.max(1, 0.15 * s);
      const lines: [number, boolean][] = it.lanes === 2 ? [[0, false], [3.25, true], [-3.25, true]] : [[0, true]];
      for (const [dy, dash] of lines) for (const sg of [-1, 1]) {
        g.setLineDash(dash ? [5 * s, 5 * s] : []);
        const [ax, ay] = P(sg * (hw + 1), it.y + dy); const [bx] = P(sg * 1000, 0);
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, ay); g.stroke();
      }
      g.setLineDash([]);
    }
    // 中央線
    g.strokeStyle = '#f2f2f2'; g.lineWidth = Math.max(1, 0.15 * s); g.setLineDash([5 * s, 5 * s]);
    g.beginPath(); { const [x, y0] = P(0, yA); const [, y1] = P(0, yB); g.moveTo(x, y0); g.lineTo(x, y1); } g.stroke(); g.setLineDash([]);
    // 建物
    for (const b of c.buildings) {
      if (b.y1 < yA || b.y0 > yB) continue;
      const [x0, y0] = P(b.x0, b.y1); const [x1, y1] = P(b.x1, b.y0);
      g.fillStyle = b.kind === 'office' ? '#8e98a3' : '#d9c7a8'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
      g.strokeStyle = 'rgba(0,0,0,.3)'; g.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    const car = (x: number, y: number, hx: number, hy: number, color: string, light: boolean) => {
      const [px, py] = P(x, y);
      g.save(); g.translate(px, py); g.rotate(Math.atan2(hx, hy));
      g.fillStyle = color; g.fillRect(-0.95 * s, -2.5 * s, 1.9 * s, 5 * s);
      if (light) { g.fillStyle = Math.floor(t * 3) % 2 ? '#ff2020' : '#501010'; g.fillRect(-0.8 * s, -1.6 * s, 1.6 * s, 0.5 * s); }
      g.restore();
    };
    car(ownX, ownY, 0, 1, '#2f6fd6', false);
    if (amb) car(amb.x, amb.y, amb.hx, amb.hy, '#f7f7f7', true);
    const msg = 'この端末では3D表示が使えないため、上から見た表示にしています（音の計算は同じです）';
    g.font = '12px system-ui, sans-serif';
    const tw = g.measureText(msg).width;
    const by = Math.max(40, H * 0.08);
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(W / 2 - tw / 2 - 10, by - 15, tw + 20, 22);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(msg, W / 2, by); g.textAlign = 'left';
    return { mirror: null };
  }
  dispose() { /* 何もしない */ }
}
