/** 運転席視点の3D表示（three.js）。2Dの (x, y) を three の (x, 高さ, -y) に対応させる。 */
import * as THREE from 'three';
import { roadHalfWidth, segmentAt, type Course } from '../sim/course';
import { DRIVING, LISTENER } from '../sim/assumptions';
import type { Pose } from '../sim/acoustics';

const Z = (y: number) => -y;

export class DriveScene {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  mirrorCam: THREE.PerspectiveCamera;
  private amb: THREE.Group;
  private lightL: THREE.MeshBasicMaterial; private lightR: THREE.MeshBasicMaterial;

  constructor(private canvas: HTMLCanvasElement, private course: Course) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.autoClear = false;
    this.scene.background = new THREE.Color(0xbfd6ea);
    this.scene.fog = new THREE.Fog(0xbfd6ea, 120, 520);
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 900);
    this.mirrorCam = new THREE.PerspectiveCamera(30, 3, 0.1, 600);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x667755, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(80, 140, 60); this.scene.add(sun);
    this.build();
    const a = this.buildAmbulance();
    this.amb = a.group; this.lightL = a.l; this.lightR = a.r;
    this.amb.visible = false; this.scene.add(this.amb);
    // ルームミラーは左右反転して描くので、面の向きに依存しないようにする
    this.scene.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) m.side = THREE.DoubleSide; });
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 80 : 62;
    this.camera.updateProjectionMatrix();
  }

  private build() {
    const c = this.course;
    const y0 = -160, y1 = c.length + 260;
    const mats = {
      ground: new THREE.MeshLambertMaterial({ color: 0x8fa37a }),
      road: new THREE.MeshLambertMaterial({ color: 0x55585c }),
      walk: new THREE.MeshLambertMaterial({ color: 0xa9a49a }),
      white: new THREE.MeshBasicMaterial({ color: 0xf2f2f2 }),
      yellow: new THREE.MeshBasicMaterial({ color: 0xf0c020 }),
    };
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1400, y1 - y0 + 600), mats.ground);
    ground.rotation.x = -Math.PI / 2; ground.position.set(0, -0.02, Z((y0 + y1) / 2)); this.scene.add(ground);

    // 道路と歩道（幅が連続的に変わる帯）
    const sw = DRIVING.sidewalk.value;
    const roadV: number[] = [], walkV: number[] = [];
    const strip = (arr: number[], xa0: number, xa1: number, xb0: number, xb1: number, ya: number, yb: number, h: number) => {
      arr.push(xa0, h, Z(ya), xa1, h, Z(ya), xb1, h, Z(yb), xa0, h, Z(ya), xb1, h, Z(yb), xb0, h, Z(yb));
    };
    const inInter = (y: number) => c.intersections.some((i) => Math.abs(y - i.y) < i.halfWidth + 0.01);
    const step = 2;
    for (let y = y0; y < y1; y += step) {
      const wa = roadHalfWidth(c, y), wb = roadHalfWidth(c, y + step);
      strip(roadV, -wa, wa, -wb, wb, y, y + step, 0);
      if (!inInter(y + step / 2)) {
        strip(walkV, -wa - sw, -wa, -wb - sw, -wb, y, y + step, 0.15);
        strip(walkV, wa, wa + sw, wb, wb + sw, y, y + step, 0.15);
      }
    }
    for (const it of c.intersections) {
      strip(roadV, -700, 700, -700, 700, it.y - it.halfWidth, it.y + it.halfWidth, 0.005);
      // 交差道路の歩道
      for (const s of [-1, 1]) {
        const ya = s < 0 ? it.y - it.halfWidth - sw : it.y + it.halfWidth;
        const yb = ya + sw;
        const w = roadHalfWidth(c, it.y);
        strip(walkV, -700, -w, -700, -w, ya, yb, 0.15);
        strip(walkV, w, 700, w, 700, ya, yb, 0.15);
      }
    }
    this.scene.add(mesh(roadV, mats.road), mesh(walkV, mats.walk));

    // 区画線
    const lineV: number[] = [];
    const lw = DRIVING.laneWidth.value;
    const box = (x: number, y: number, w: number, l: number) => strip(lineV, x - w / 2, x + w / 2, x - w / 2, x + w / 2, y, y + l, 0.02);
    for (let y = y0; y < y1; y += 1) {
      if (inInter(y) || inInter(y + 1)) continue;
      const seg = segmentAt(c, y);
      const hw = roadHalfWidth(c, y);
      const dashOn = Math.floor(y / 5) % 2 === 0;
      if (seg.lanes === 2 || dashOn) box(0, y, 0.15, 1); // 中央線（片側2車線は実線）
      box(-hw + 0.2, y, 0.15, 1); box(hw - 0.2, y, 0.15, 1); // 外側線
      if (seg.lanes === 2 && hw > lw * 1.5 && dashOn) { box(-lw, y, 0.12, 1); box(lw, y, 0.12, 1); }
    }
    for (const it of c.intersections) {
      const hw = roadHalfWidth(c, it.y - it.halfWidth - 3);
      strip(lineV, -hw, 0, -hw, 0, it.y - it.halfWidth - 3.45, it.y - it.halfWidth - 3, 0.02); // 停止線
      strip(lineV, 0, hw, 0, hw, it.y + it.halfWidth + 3, it.y + it.halfWidth + 3.45, 0.02);
      for (let x = -690; x < 690; x += 10) if (Math.abs(x) > hw + 2) strip(lineV, x, x + 5, x, x + 5, it.y - 0.075, it.y + 0.075, 0.02);
    }
    this.scene.add(mesh(lineV, mats.white));

    // 建物
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const palette = { res: [0xe8dcc6, 0xd9c7a8, 0xc9b79c, 0xece6da, 0xb8a58a], city: [0x8e98a3, 0x7c8794, 0xa4acb3, 0x6f7b88, 0x9aa7b5] };
    const matCache = new Map<number, THREE.Material>();
    const matOf = (col: number) => { if (!matCache.has(col)) matCache.set(col, new THREE.MeshLambertMaterial({ color: col })); return matCache.get(col)!; };
    c.buildings.forEach((b, i) => {
      const city = b.h > 12;
      const col = (city ? palette.city : palette.res)[i % 5];
      const m = new THREE.Mesh(geo, matOf(col));
      m.scale.set(b.x1 - b.x0, b.h, b.y1 - b.y0);
      m.position.set((b.x0 + b.x1) / 2, b.h / 2, Z((b.y0 + b.y1) / 2));
      this.scene.add(m);
      if (!city) { // 屋根
        const roof = new THREE.Mesh(geo, matOf(0x6b4a3a));
        roof.scale.set(b.x1 - b.x0 + 0.6, 0.5, b.y1 - b.y0 + 0.6);
        roof.position.set((b.x0 + b.x1) / 2, b.h + 0.25, Z((b.y0 + b.y1) / 2));
        this.scene.add(roof);
      } else { // 窓の帯
        const win = matOf(0x3d4f63);
        for (let h = 3; h < b.h - 1; h += 3.5) {
          const band = new THREE.Mesh(geo, win);
          band.scale.set(b.x1 - b.x0 + 0.08, 1.2, b.y1 - b.y0 + 0.08);
          band.position.set((b.x0 + b.x1) / 2, h, Z((b.y0 + b.y1) / 2));
          this.scene.add(band);
        }
      }
    });
    // 「建物なし」の区間には街路樹を少し
    const tree = new THREE.MeshLambertMaterial({ color: 0x4f7a3f });
    const cone = new THREE.ConeGeometry(1.6, 5, 7);
    for (let y = y0; y < y1; y += 14) {
      if (segmentAt(c, y).env !== 'none' || inInter(y)) continue;
      for (const s of [-1, 1]) {
        const t = new THREE.Mesh(cone, tree);
        t.position.set(s * (roadHalfWidth(c, y) + sw + 4), 2.5, Z(y)); this.scene.add(t);
      }
    }
  }

  private buildAmbulance() {
    const g = new THREE.Group();
    const white = new THREE.MeshLambertMaterial({ color: 0xf7f7f7 });
    const red = new THREE.MeshLambertMaterial({ color: 0xd42a2a });
    const glass = new THREE.MeshLambertMaterial({ color: 0x223344 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 2.3, 5.2), white); body.position.y = 1.35; g.add(body);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.25, 5.22), red); stripe.position.y = 1.0; g.add(stripe);
    const ws = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.7, 0.05), glass); ws.position.set(0, 1.9, -2.61); g.add(ws);
    const l = new THREE.MeshBasicMaterial({ color: 0xff2020 }), r = new THREE.MeshBasicMaterial({ color: 0xff2020 });
    const bl = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.35), l); bl.position.set(-0.45, 2.6, -2.2); g.add(bl);
    const br = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.35), r); br.position.set(0.45, 2.6, -2.2); g.add(br);
    const wheel = new THREE.MeshLambertMaterial({ color: 0x222222 });
    for (const [x, z] of [[-0.95, -1.7], [0.95, -1.7], [-0.95, 1.7], [0.95, 1.7]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12), wheel);
      w.rotation.z = Math.PI / 2; w.position.set(x, 0.38, z); g.add(w);
    }
    return { group: g, l, r };
  }

  /** 1フレーム描画 */
  render(ownX: number, ownY: number, amb: Pose | null, t: number) {
    const eyeX = ownX + LISTENER.driverOffset.value;
    this.camera.position.set(eyeX, LISTENER.earHeight.value, Z(ownY));
    this.camera.lookAt(eyeX, LISTENER.earHeight.value - 0.4, Z(ownY + 30));
    if (amb) {
      this.amb.visible = true;
      this.amb.position.set(amb.x, 0, Z(amb.y));
      this.amb.rotation.y = Math.atan2(-amb.hx, amb.hy); // 車体の -Z が進行方向
      const on = Math.floor(t * 3) % 2 === 0;
      this.lightL.color.setHex(on ? 0xff2020 : 0x501010);
      this.lightR.color.setHex(on ? 0x501010 : 0xff2020);
    } else this.amb.visible = false;

    const r = this.renderer;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    r.setScissorTest(false); r.clear();
    r.setViewport(0, 0, w, h); r.render(this.scene, this.camera);
    // ルームミラー（左右反転）
    const mw = Math.min(260, w * 0.28), mh = mw / 3.2;
    const mx = (w - mw) / 2 + w * 0.05, my = h - mh - 10;
    this.mirrorCam.position.set(ownX, 1.25, Z(ownY - 1.2));
    this.mirrorCam.lookAt(ownX, 1.1, Z(ownY - 40));
    this.mirrorCam.aspect = mw / mh; this.mirrorCam.updateProjectionMatrix();
    this.mirrorCam.projectionMatrix.elements[0] *= -1;
    this.mirrorCam.projectionMatrixInverse.copy(this.mirrorCam.projectionMatrix).invert();
    r.setScissorTest(true); r.setScissor(mx, my, mw, mh); r.setViewport(mx, my, mw, mh);
    r.render(this.scene, this.mirrorCam);
    r.setScissorTest(false);
    return { mirror: { x: mx, y: h - my - mh, w: mw, h: mh } };
  }

  dispose() {
    this.renderer.dispose();
    this.scene.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
  }
}

function mesh(v: number[], mat: THREE.Material) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  return m;
}
