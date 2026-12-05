import * as THREE from "three";
import { clamp, type AvatarCtx, type AvatarGesture, type AvatarRig } from "./avatarCore";
import type { AlfredStatus } from "./states";

/**
 * Встроенный 3D-Альфред — британский дворецкий (версия 2: реалистичная и плавная).
 *
 * Что изменилось по сравнению с первой версией:
 *  • голова — не набор эллипсоидов, а одна скульптурная сетка (лоб, надбровные дуги, глазницы,
 *    нос, скулы, подбородок, носогубные складки, морщины) с цветом кожи по вершинам;
 *  • настоящие глаза: склера, радужка с текстурой, зрачок, роговица с бликом и два века,
 *    которые моргают; взгляд ведёт голову, а не наоборот; микросаккады;
 *  • материалы MeshPhysical: подсветка кожи «под поверхностью» (sheen), ткань фрака с фактурой,
 *    лакированные туфли, золото;
 *  • рот с губами, зубами и полостью, форма рта зависит от «слога»;
 *  • анимация построена на пружинах (второго порядка) и смешивании поз — без резких переходов,
 *    с дыханием, переносом веса, моргающими паузами и живыми жестами при речи.
 */

/* ───────────── математика анимации ───────────── */

const TAU = Math.PI * 2;
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** гладкий псевдослучайный шум -1..1 без таблиц */
const noise = (t: number, seed = 0) =>
  (Math.sin(t * 1.0 + seed * 12.9898) * 0.5 + Math.sin(t * 2.31 + seed * 78.233) * 0.3 + Math.sin(t * 4.77 + seed * 37.719) * 0.2);

/** Пружина второго порядка: плавный разгон и торможение, лёгкая инерция */
class Spring {
  x: number;
  v = 0;
  constructor(
    public freq: number,
    public zeta = 0.85,
    x0 = 0,
  ) {
    this.x = x0;
  }
  step(target: number, dt: number) {
    const w = TAU * this.freq;
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = w * w * (target - this.x) - 2 * this.zeta * w * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

interface Pose {
  th: number; // взмах плеча вперёд (отрицательное = вперёд)
  out: number; // отведение в сторону
  yaw: number; // разворот к центру тела
  e: number; // сгиб локтя (отрицательное = вперёд)
}

const REST: Pose = { th: -0.04, out: 0.1, yaw: 0, e: -0.18 };
const BELLY: Pose = { th: -0.3, out: 0.04, yaw: 0.95, e: -1.45 };
const CHIN: Pose = { th: -0.55, out: 0.0, yaw: 0.75, e: -2.25 };
const EAR: Pose = { th: -0.05, out: 0.62, yaw: 0.25, e: -2.35 };
const ERR: Pose = { th: -0.45, out: 0.5, yaw: 0.25, e: -1.7 };
const BACK: Pose = { th: 0.12, out: 0.05, yaw: -0.35, e: -0.6 };

const STATES: AlfredStatus[] = ["idle", "listening", "thinking", "speaking", "error"];

/** Базовые позы для каждого состояния (A — ведущая рука, B — вторая) */
function statePose(status: AlfredStatus, arm: "A" | "B"): Pose {
  switch (status) {
    case "listening":
      return arm === "A" ? EAR : BELLY;
    case "thinking":
      return arm === "A" ? CHIN : { ...BELLY, th: -0.2, yaw: 1.15, e: -1.6 };
    case "speaking":
      return arm === "A" ? { th: -0.5, out: 0.28, yaw: 0.5, e: -1.2 } : BELLY;
    case "error":
      return ERR;
    default:
      return arm === "A" ? BELLY : { ...BACK, th: -0.02, out: 0.1, yaw: 0.0, e: -0.2 };
  }
}

/* ───────────── процедурные текстуры ───────────── */

function canvasTex(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, srgb = true) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d")!, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const skinBump = () =>
  canvasTex(
    256,
    (g, s) => {
      g.fillStyle = "#808080";
      g.fillRect(0, 0, s, s);
      for (let i = 0; i < 9000; i++) {
        const v = 110 + Math.random() * 50;
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.beginPath();
        g.arc(Math.random() * s, Math.random() * s, 0.6 + Math.random() * 1.1, 0, TAU);
        g.fill();
      }
    },
    false,
  );

const fabricBump = () =>
  canvasTex(
    128,
    (g, s) => {
      g.fillStyle = "#777";
      g.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 2) {
        for (let x = 0; x < s; x += 2) {
          const v = (x / 2 + y / 2) % 2 ? 150 : 100;
          g.fillStyle = `rgb(${v},${v},${v})`;
          g.fillRect(x, y, 2, 2);
        }
      }
    },
    false,
  );

const hairBump = () =>
  canvasTex(
    512,
    (g, s) => {
      g.fillStyle = "#777";
      g.fillRect(0, 0, s, s);
      for (let i = 0; i < 2600; i++) {
        const x = Math.random() * s;
        const v = 70 + Math.random() * 150;
        g.strokeStyle = `rgb(${v},${v},${v})`;
        g.lineWidth = 0.6 + Math.random() * 1.2;
        g.beginPath();
        g.moveTo(x, 0);
        g.bezierCurveTo(x + (Math.random() - 0.5) * 8, s * 0.3, x + (Math.random() - 0.5) * 8, s * 0.7, x + (Math.random() - 0.5) * 10, s);
        g.stroke();
      }
    },
    false,
  );

const irisTex = () =>
  canvasTex(256, (g, s) => {
    const c = s / 2;
    g.fillStyle = "#050607";
    g.fillRect(0, 0, s, s);
    // основа радужки
    const base = g.createRadialGradient(c, c, s * 0.12, c, c, c);
    base.addColorStop(0, "#6f8591");
    base.addColorStop(0.55, "#4f6a78");
    base.addColorStop(0.9, "#2a3b46");
    base.addColorStop(1, "#10181d");
    g.fillStyle = base;
    g.beginPath();
    g.arc(c, c, c * 0.98, 0, TAU);
    g.fill();
    // радиальные волокна
    for (let i = 0; i < 380; i++) {
      const a = Math.random() * TAU;
      const r0 = c * (0.22 + Math.random() * 0.15);
      const r1 = c * (0.6 + Math.random() * 0.38);
      g.strokeStyle = Math.random() > 0.5 ? "rgba(190,210,220,0.22)" : "rgba(15,25,32,0.35)";
      g.lineWidth = 0.7 + Math.random() * 1.4;
      g.beginPath();
      g.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
      g.lineTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
      g.stroke();
    }
    // зрачок и тёмный лимб
    g.fillStyle = "#020202";
    g.beginPath();
    g.arc(c, c, c * 0.36, 0, TAU);
    g.fill();
    g.strokeStyle = "rgba(5,8,10,0.9)";
    g.lineWidth = s * 0.05;
    g.beginPath();
    g.arc(c, c, c * 0.95, 0, TAU);
    g.stroke();
  });

/* ───────────── профиль торса ───────────── */

function interp(keys: [number, number][], y: number) {
  if (y <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (y <= keys[i][0]) {
      const [y0, r0] = keys[i - 1];
      const [y1, r1] = keys[i];
      return r0 + ((y - y0) / (y1 - y0)) * (r1 - r0);
    }
  }
  return keys[keys.length - 1][1];
}

const TORSO_KEYS: [number, number][] = [
  [0, 0.14],
  [0.1, 0.155],
  [0.28, 0.19],
  [0.4, 0.2],
  [0.5, 0.165],
  [0.57, 0.08],
  [0.6, 0.02],
];
const torsoR = (y: number) => interp(TORSO_KEYS, y);

function torsoSlice(y0: number, y1: number, grow: number, phiStart: number, phiLen: number) {
  const pts: THREE.Vector2[] = [];
  const n = 16;
  for (let i = 0; i <= n; i++) {
    const y = y0 + ((y1 - y0) * i) / n;
    pts.push(new THREE.Vector2(torsoR(y) * grow, y));
  }
  return new THREE.LatheGeometry(pts, 48, phiStart, phiLen);
}

/** Трубка с плавным сужением — усы, брови, пряди */
function taperedTube(points: THREE.Vector3[], radius: (t: number) => number, radial = 8, segs = 24) {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, segs, 1, radial, false);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const ring = radial + 1;
  const c = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, c);
    const r = radius(t);
    for (let j = 0; j < ring; j++) {
      const idx = i * ring + j;
      v.fromBufferAttribute(pos, idx).sub(c).multiplyScalar(r).add(c);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

/* ───────────── голова: скульптурная сетка ───────────── */

const RX = 0.093;
const RY = 0.122;
const RZ = 0.104;
const MOUTH_Y = -0.066;

function buildHead() {
  const geo = new THREE.SphereGeometry(1, 128, 96);
  geo.rotateY(-Math.PI / 2); // шов UV уходит на затылок, под волосы
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const n = pos.count;
  const dirs = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  const v = new THREE.Vector3();

  const gauss = (x: number, y: number, z: number, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
    const dx = (x - cx) / sx;
    const dy = (y - cy) / sy;
    const dz = (z - cz) / sz;
    return Math.exp(-(dx * dx + dy * dy + dz * dz));
  };

  const skin = new THREE.Color(0xe3b99e);
  const flush = new THREE.Color(0xd98f80);
  const lipC = new THREE.Color(0xc4786f);
  const shade = new THREE.Color(0xb48a78);
  const tmp = new THREE.Color();

  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i); // единичный вектор направления
    dirs[i * 3] = v.x;
    dirs[i * 3 + 1] = v.y;
    dirs[i * 3 + 2] = v.z;
    let x = v.x * RX;
    let y = v.y * RY;
    let z = v.z * RZ;

    // сужение к подбородку и более «мужская» челюсть
    const low = clamp((-0.05 - v.y) / 0.85, 0, 1);
    x *= 1 - 0.27 * Math.pow(low, 1.4);
    z *= 1 - 0.1 * Math.pow(low, 2);
    if (v.y < -0.82) y = -RY * (0.82 + (v.y + 0.82) * 0.55);
    // затылок чуть больше, лицо чуть плоское
    if (v.z < 0) z *= 1.04;
    if (v.z > 0.3) z *= 1 - 0.035 * smoothstep(0.3, 0.8, v.z) * (1 - Math.abs(v.x));

    const ax = Math.abs(x);
    let d = 0; // смещение вдоль нормали (в метрах)
    // лоб и надбровные дуги
    d += 0.0075 * gauss(ax, y, z, 0.034, 0.043, 0.098, 0.034, 0.011, 0.04);
    d += 0.0035 * gauss(ax, y, z, 0.0, 0.07, 0.1, 0.05, 0.03, 0.05);
    // глазницы
    d -= 0.0075 * gauss(ax, y, z, 0.037, 0.018, 0.092, 0.017, 0.014, 0.03);
    // переносица, спинка и кончик носа, крылья
    d += 0.009 * gauss(ax, y, z, 0.0, 0.0, 0.1, 0.009, 0.034, 0.03);
    d += 0.012 * gauss(ax, y, z, 0.0, -0.03, 0.106, 0.011, 0.012, 0.03);
    d += 0.006 * gauss(ax, y, z, 0.014, -0.034, 0.1, 0.008, 0.008, 0.03);
    d += 0.004 * gauss(ax, y, z, 0.0, -0.046, 0.098, 0.016, 0.006, 0.03); // подносовая зона
    // скулы и впадины под ними
    d += 0.0075 * gauss(ax, y, z, 0.064, -0.014, 0.068, 0.026, 0.022, 0.04);
    d -= 0.0045 * gauss(ax, y, z, 0.058, -0.052, 0.07, 0.022, 0.02, 0.04);
    // носогубные складки
    d -= 0.0025 * gauss(ax, y, z, 0.03, -0.052, 0.098, 0.006, 0.022, 0.03);
    // губы, ямка над подбородком, подбородок
    d += 0.0055 * gauss(ax, y, z, 0.0, -0.057, 0.098, 0.019, 0.007, 0.03);
    d += 0.0055 * gauss(ax, y, z, 0.0, -0.075, 0.094, 0.018, 0.008, 0.03);
    d -= 0.003 * gauss(ax, y, z, 0.0, -0.088, 0.09, 0.016, 0.004, 0.03);
    d += 0.011 * gauss(ax, y, z, 0.0, -0.108, 0.082, 0.026, 0.016, 0.04);
    // виски
    d -= 0.004 * gauss(ax, y, z, 0.088, 0.035, 0.015, 0.02, 0.04, 0.05);
    // морщины лба и «гусиные лапки» — тонкая рябь
    const foreheadW = gauss(ax, y, z, 0.0, 0.075, 0.09, 0.06, 0.03, 0.05);
    d += 0.0007 * Math.sin(y * 520) * foreheadW;
    d += 0.0005 * Math.sin((ax * 0.8 + y * 1.4) * 420) * gauss(ax, y, z, 0.075, 0.015, 0.06, 0.02, 0.02, 0.04);

    x += v.x * d;
    y += v.y * d;
    z += v.z * d;
    pos.setXYZ(i, x, y, z);

    // цвет кожи по вершинам: румянец, губы, тени вокруг глаз
    tmp.copy(skin);
    tmp.lerp(flush, 0.38 * gauss(ax, y, z, 0.06, -0.03, 0.07, 0.024, 0.024, 0.04) + 0.3 * gauss(ax, y, z, 0.0, -0.03, 0.106, 0.012, 0.012, 0.03));
    tmp.lerp(lipC, 0.75 * gauss(ax, y, z, 0.0, -0.066, 0.096, 0.02, 0.012, 0.03));
    tmp.lerp(shade, 0.35 * gauss(ax, y, z, 0.037, 0.0, 0.092, 0.02, 0.02, 0.03));
    tmp.lerp(shade, 0.14 * smoothstep(-0.06, -0.12, y) * smoothstep(0.1, 0.9, v.z)); // лёгкая тень на подбородке
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  // запоминаем базовые позиции для анимации челюсти
  const base = Float32Array.from(pos.array as Float32Array);

  // вершины, участвующие в открывании рта
  const jawIdx: number[] = [];
  const jawW: number[] = [];
  for (let i = 0; i < n; i++) {
    const y = base[i * 3 + 1];
    const w = smoothstep(MOUTH_Y + 0.004, MOUTH_Y - 0.016, y) * smoothstep(-0.05, 0.4, dirs[i * 3 + 2]);
    if (w > 0.002) {
      jawIdx.push(i);
      jawW.push(w);
    }
  }
  return { geo, base, dirs, jawIdx: Int32Array.from(jawIdx), jawW: Float32Array.from(jawW) };
}

/** Волосы — «оболочка» поверх черепа: зачёсаны назад, виски и затылок, вырез под лицом и ушами. */
function buildHair(head: ReturnType<typeof buildHead>) {
  const { geo, dirs } = head;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nor = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const idx = geo.index!;
  const n = pos.count;
  const keep = new Int32Array(n).fill(-1);
  const p: number[] = [];
  const nn: number[] = [];
  const uu: number[] = [];
  let m = 0;
  for (let i = 0; i < n; i++) {
    const vx = dirs[i * 3];
    const vy = dirs[i * 3 + 1];
    const vz = dirs[i * 3 + 2];
    const front = smoothstep(0.0, 0.55, vz);
    let hl = lerp(-0.34, 0.69 - 0.33 * smoothstep(0.62, 0.97, Math.abs(vx)), front);
    // вырез под ухом
    const earDx = Math.abs(vx) - 0.97;
    const earD = Math.hypot(earDx * 1.3, (vy + 0.02) * 1.1, (vz + 0.02) * 1.6);
    if (Math.abs(vx) > 0.7 && earD < 0.28) hl = Math.max(hl, 0.55);
    if (vy <= hl) continue;
    // толщина: объём на макушке, чуб, спад к границе
    const top = smoothstep(0.35, 0.95, vy);
    const quiff = smoothstep(0.25, 0.85, vz) * smoothstep(0.5, 0.92, vy);
    const lumps = 0.0022 * Math.sin(vx * 23 + vz * 9) * Math.sin(vy * 19 + vx * 7);
    const edge = smoothstep(hl, hl + 0.1, vy);
    const th = (0.0055 + 0.011 * top + 0.012 * quiff + lumps) * (0.25 + 0.75 * edge);
    keep[i] = m++;
    p.push(pos.getX(i) + nor.getX(i) * th, pos.getY(i) + nor.getY(i) * th, pos.getZ(i) + nor.getZ(i) * th);
    nn.push(nor.getX(i), nor.getY(i), nor.getZ(i));
    uu.push(uv.getX(i) * 6, uv.getY(i) * 3);
  }
  const ind: number[] = [];
  for (let f = 0; f < idx.count; f += 3) {
    const a = keep[idx.getX(f)];
    const b = keep[idx.getX(f + 1)];
    const c = keep[idx.getX(f + 2)];
    if (a >= 0 && b >= 0 && c >= 0) ind.push(a, b, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nn, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uu, 2));
  g.setIndex(ind);
  g.computeVertexNormals();
  return g;
}

/* ───────────── сборка персонажа ───────────── */

export function createButler(): AvatarRig {
  const root = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(o: T) => {
    disposables.push(o);
    return o;
  };

  const sBump = track(skinBump());
  sBump.repeat.set(5, 4);
  const fBump = track(fabricBump());
  fBump.repeat.set(10, 10);
  const hBump = track(hairBump());

  const phys = (o: THREE.MeshPhysicalMaterialParameters) => track(new THREE.MeshPhysicalMaterial(o));
  const skinProps: THREE.MeshPhysicalMaterialParameters = {
    roughness: 0.58,
    metalness: 0,
    bumpMap: sBump,
    bumpScale: 0.35,
    sheen: 0.6,
    sheenColor: new THREE.Color(0xff7a5c),
    sheenRoughness: 0.45,
    clearcoat: 0.12,
    clearcoatRoughness: 0.5,
    // имитация подповерхностного рассеивания: в тени кожа не «серая пластмасса», а тёплая, с красноватым подтоном
    emissive: new THREE.Color(0x4a1408),
    emissiveIntensity: 0.16,
  };
  const M = {
    coat: phys({ color: 0x151a22, roughness: 0.78, bumpMap: fBump, bumpScale: 0.6, sheen: 1, sheenColor: new THREE.Color(0x46536a), sheenRoughness: 0.55 }),
    vest: phys({ color: 0x4d5d74, roughness: 0.5, bumpMap: fBump, bumpScale: 0.4, sheen: 0.8, sheenColor: new THREE.Color(0x9fb4d0), sheenRoughness: 0.4 }),
    shirt: phys({ color: 0xf6f7f9, roughness: 0.82, bumpMap: fBump, bumpScale: 0.25, sheen: 0.6, sheenColor: new THREE.Color(0xffffff), sheenRoughness: 0.6 }),
    pants: phys({ color: 0x13171e, roughness: 0.75, bumpMap: fBump, bumpScale: 0.5, sheen: 0.7, sheenColor: new THREE.Color(0x384358) }),
    skin: phys({ ...skinProps, color: 0xffffff, vertexColors: true }),
    skinPlain: phys({ ...skinProps, color: 0xe3b99e }),
    hair: phys({ color: 0xd9dde2, roughness: 0.62, bumpMap: hBump, bumpScale: 1.4, sheen: 1, sheenColor: new THREE.Color(0xffffff), sheenRoughness: 0.35 }),
    tie: phys({ color: 0x9d0f27, roughness: 0.4, sheen: 1, sheenColor: new THREE.Color(0xff6a7a), sheenRoughness: 0.3 }),
    glove: phys({ color: 0xf8f8f8, roughness: 0.78, bumpMap: fBump, bumpScale: 0.2, sheen: 0.5, sheenColor: new THREE.Color(0xffffff) }),
    shoe: phys({ color: 0x07080a, roughness: 0.28, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 }),
    gold: phys({ color: 0xe6bd55, roughness: 0.22, metalness: 1 }),
    eyeWhite: phys({ color: 0xf2ede6, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.15 }),
    iris: phys({ color: 0xffffff, map: track(irisTex()), roughness: 0.35 }),
    cornea: phys({ color: 0xffffff, roughness: 0.02, clearcoat: 1, clearcoatRoughness: 0, transparent: true, opacity: 0.1, depthWrite: false }),
    lip: phys({ color: 0xb9675f, roughness: 0.42, sheen: 0.4, sheenColor: new THREE.Color(0xff8a80), clearcoat: 0.3, clearcoatRoughness: 0.35 }),
    cavity: phys({ color: 0x2b0b10, roughness: 0.8 }),
    teeth: phys({ color: 0xece6d8, roughness: 0.35 }),
    nostril: phys({ color: 0x3a1e1c, roughness: 0.9 }),
    glass: track(new THREE.MeshPhysicalMaterial({ color: 0xcfeeff, roughness: 0.03, clearcoat: 1, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, emissive: 0x00ff88, emissiveIntensity: 0.08 })),
  };

  const geo = <T extends THREE.BufferGeometry>(g: T) => track(g);
  const sph = (r: number, sx = 1, sy = 1, sz = 1, m: THREE.Material = M.skinPlain, ws = 32, hs = 22) => {
    const me = new THREE.Mesh(geo(new THREE.SphereGeometry(r, ws, hs)), m);
    me.scale.set(sx, sy, sz);
    return me;
  };
  const cyl = (rt: number, rb: number, h: number, m: THREE.Material, seg = 28) => new THREE.Mesh(geo(new THREE.CylinderGeometry(rt, rb, h, seg)), m);

  /* ── ноги: бедро → колено → стопа (суставы нужны для походки) ── */
  const HIP = 0.92;
  interface Leg {
    s: number;
    hip: THREE.Group;
    knee: THREE.Group;
    foot: THREE.Group;
  }
  const legs: Leg[] = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.088, HIP, 0);
    root.add(hip);
    const thigh = cyl(0.078, 0.067, 0.46, M.pants);
    thigh.position.y = -0.23;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.46;
    hip.add(knee);
    knee.add(sph(0.067, 1, 1, 1, M.pants, 20, 14));
    const shin = cyl(0.067, 0.058, 0.46, M.pants);
    shin.position.y = -0.23;
    knee.add(shin);
    const foot = new THREE.Group();
    foot.position.y = -0.46; // щиколотка
    knee.add(foot);
    const shoe = sph(0.085, 1, 0.55, 2.05, M.shoe, 36, 24);
    shoe.position.set(0, 0.045, 0.068);
    foot.add(shoe);
    const sole = sph(0.086, 1.0, 0.16, 2.08, M.pants, 28, 12);
    sole.position.set(0, 0.008, 0.068);
    foot.add(sole);
    legs.push({ s, hip, knee, foot });
  }

  /* ── верхняя часть ── */
  const upper = new THREE.Group();
  upper.position.y = HIP;
  root.add(upper);
  const torso = new THREE.Group();
  upper.add(torso);

  const coat = new THREE.Mesh(geo(new THREE.LatheGeometry(Array.from({ length: 17 }, (_, i) => new THREE.Vector2(torsoR((0.6 * i) / 16), (0.6 * i) / 16)), 56)), M.coat);
  coat.scale.set(1.3, 1, 0.8);
  torso.add(coat);
  const vest = new THREE.Mesh(geo(torsoSlice(0.0, 0.4, 1.012, -0.66, 1.32)), M.vest);
  vest.scale.set(1.3, 1, 0.8);
  torso.add(vest);
  const shirt = new THREE.Mesh(geo(torsoSlice(0.3, 0.57, 1.02, -0.34, 0.68)), M.shirt);
  shirt.scale.set(1.3, 1, 0.8);
  torso.add(shirt);

  // лацканы фрака
  for (const s of [-1, 1]) {
    const sh = new THREE.Shape();
    sh.moveTo(0, 0);
    sh.lineTo(s * 0.062, 0.02);
    sh.lineTo(s * 0.085, 0.2);
    sh.lineTo(s * 0.045, 0.285);
    sh.lineTo(s * 0.008, 0.2);
    sh.closePath();
    const lap = new THREE.Mesh(geo(new THREE.ExtrudeGeometry(sh, { depth: 0.004, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 2 })), M.coat);
    lap.position.set(s * 0.012, 0.29, 0.1415);
    lap.rotation.set(-0.14, s * -0.16, s * -0.03);
    torso.add(lap);
  }
  // пуговицы жилета
  for (const y of [0.05, 0.14, 0.23]) {
    const b = sph(0.0095, 1, 1, 0.6, M.gold, 16, 12);
    b.position.set(0, y, torsoR(y) * 0.8 * 1.035);
    torso.add(b);
  }
  // цепочка карманных часов
  const chainPts = [new THREE.Vector3(0.01, 0.2, 0.158), new THREE.Vector3(0.07, 0.16, 0.152), new THREE.Vector3(0.12, 0.18, 0.138)];
  torso.add(new THREE.Mesh(geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(chainPts), 20, 0.0016, 6)), M.gold));
  // нагрудный платок
  const pocket = new THREE.Mesh(geo(new THREE.BoxGeometry(0.04, 0.026, 0.006)), M.shirt);
  pocket.position.set(-0.115, 0.34, 0.143);
  pocket.rotation.set(-0.12, 0.35, 0.1);
  torso.add(pocket);
  // фалды (качаются при ходьбе и поклоне)
  const tails: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const tail = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.078, 0.045, 0.64, 4, 1)), M.coat);
    tail.scale.set(1.0, 1, 0.34);
    tail.rotation.y = Math.PI / 4;
    tail.position.set(s * 0.078, -0.29, -0.1);
    tail.rotation.x = -0.07;
    torso.add(tail);
    tails.push(tail);
  }
  // шея, воротничок
  const neck = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.047, 0.056, 0.14, 32)), M.skinPlain);
  neck.position.y = 0.625;
  torso.add(neck);
  const collar = new THREE.Mesh(geo(new THREE.TorusGeometry(0.061, 0.0165, 12, 40)), M.shirt);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.585;
  torso.add(collar);
  for (const s of [-1, 1]) {
    const wing = new THREE.Mesh(geo(new THREE.ConeGeometry(0.013, 0.04, 4)), M.shirt);
    wing.position.set(s * 0.027, 0.598, 0.062);
    wing.rotation.set(Math.PI + 0.35, 0, s * 0.55);
    wing.scale.z = 0.4;
    torso.add(wing);
  }
  // бабочка
  const bow = new THREE.Group();
  bow.position.set(0, 0.56, 0.085);
  for (const s of [-1, 1]) {
    const wing = new THREE.Mesh(geo(new THREE.ConeGeometry(0.03, 0.062, 20)), M.tie);
    wing.rotation.z = (s * -Math.PI) / 2;
    wing.position.x = s * 0.03;
    wing.scale.z = 0.5;
    bow.add(wing);
  }
  bow.add(sph(0.0125, 1, 1, 0.9, M.tie, 16, 12));
  torso.add(bow);

  /* ── руки ── */
  interface Arm {
    s: number;
    shoulder: THREE.Group;
    elbow: THREE.Group;
    sp: { th: Spring; out: Spring; yaw: Spring; e: Spring };
    fingers: THREE.Group[];
    wrist: THREE.Group;
  }
  const makeArm = (s: number): Arm => {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.272, 0.5, 0);
    shoulder.rotation.order = "YXZ";
    shoulder.add(sph(0.056, 1, 1, 1, M.coat));
    const ua = cyl(0.051, 0.044, 0.32, M.coat);
    ua.position.y = -0.16;
    shoulder.add(ua);
    const elbow = new THREE.Group();
    elbow.position.y = -0.32;
    elbow.add(sph(0.047, 1, 1, 1, M.coat));
    const fa = cyl(0.044, 0.037, 0.27, M.coat);
    fa.position.y = -0.135;
    elbow.add(fa);
    const cuff = cyl(0.041, 0.041, 0.04, M.shirt);
    cuff.position.y = -0.265;
    elbow.add(cuff);
    const link = sph(0.006, 1, 1, 1, M.gold, 12, 8);
    link.position.set(s * 0.04, -0.262, 0.0);
    elbow.add(link);
    // кисть: ладонь + четыре пальца + большой, слегка согнуты
    const wrist = new THREE.Group();
    wrist.position.y = -0.285;
    elbow.add(wrist);
    const palm = sph(0.04, 0.95, 1.1, 0.55, M.glove, 24, 16);
    palm.position.y = -0.034;
    wrist.add(palm);
    const fingers: THREE.Group[] = [];
    for (let k = 0; k < 4; k++) {
      const fg = new THREE.Group();
      fg.position.set((k - 1.5) * 0.0165, -0.066, 0.004);
      const len = [0.036, 0.04, 0.038, 0.03][k];
      const f1 = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.0076, len, 6, 12)), M.glove);
      f1.position.y = -len / 2;
      fg.add(f1);
      const f2 = new THREE.Group();
      f2.position.y = -len;
      const f2m = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.0068, len * 0.7, 6, 12)), M.glove);
      f2m.position.y = -len * 0.35;
      f2.add(f2m);
      fg.add(f2);
      fg.rotation.x = -0.28 - k * 0.03;
      f2.rotation.x = -0.5;
      wrist.add(fg);
      fingers.push(fg);
    }
    const thumb = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.0085, 0.03, 6, 12)), M.glove);
    thumb.position.set(-s * 0.033, -0.05, 0.012);
    thumb.rotation.set(-0.3, 0, -s * 0.5);
    wrist.add(thumb);
    shoulder.add(elbow);
    torso.add(shoulder);
    return {
      s,
      shoulder,
      elbow,
      sp: { th: new Spring(2.0, 0.9, REST.th), out: new Spring(2.0, 0.9, REST.out), yaw: new Spring(2.0, 0.9, REST.yaw), e: new Spring(2.2, 0.85, REST.e) },
      fingers,
      wrist,
    };
  };
  const armA = makeArm(-1);
  const armB = makeArm(1);

  /* ── голова ── */
  const head = new THREE.Group();
  head.position.set(0, 0.665, 0);
  torso.add(head);
  const H = 0.13;
  const face = new THREE.Group();
  face.position.y = H;
  head.add(face);

  const HD = buildHead();
  track(HD.geo);
  const skull = new THREE.Mesh(HD.geo, M.skin);
  face.add(skull);
  const headPos = HD.geo.attributes.position as THREE.BufferAttribute;

  // z поверхности лица в точке (x, y)
  const front: number[] = [];
  for (let i = 0; i < headPos.count; i++) if (HD.dirs[i * 3 + 2] > 0.2) front.push(i);
  const surfZ = (x: number, y: number) => {
    let best = 1e9;
    let bz = 0.09;
    for (const i of front) {
      const dx = HD.base[i * 3] - x;
      const dy = HD.base[i * 3 + 1] - y;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        bz = HD.base[i * 3 + 2];
      }
    }
    return bz;
  };

  // волосы
  const hairGeo = track(buildHair(HD));
  face.add(new THREE.Mesh(hairGeo, M.hair));

  // уши
  for (const s of [-1, 1]) {
    const ear = sph(0.022, 0.38, 1, 0.75, M.skinPlain, 20, 14);
    ear.scale.y = 1.28;
    ear.position.set(s * 0.094, -0.012, -0.006);
    ear.rotation.y = s * 0.35;
    face.add(ear);
    const inner = sph(0.014, 0.3, 0.9, 0.6, M.nostril, 12, 8);
    inner.position.set(s * 0.0925, -0.012, -0.002);
    face.add(inner);
  }

  // ноздри
  for (const s of [-1, 1]) {
    const nz = sph(0.0034, 1.2, 0.8, 0.8, M.nostril, 10, 8);
    nz.position.set(s * 0.0075, -0.0405, surfZ(s * 0.0075, -0.0405) - 0.0006);
    face.add(nz);
  }

  /* глаза: склера + радужка + роговица + два века */
  const ER = 0.0122;
  interface Eye {
    s: number;
    pivot: THREE.Group;
    lidUp: THREE.Mesh;
    lidDn: THREE.Mesh;
  }
  const irisGeo = (() => {
    const g = new THREE.SphereGeometry(ER * 1.006, 32, 12, 0, TAU, 0, 0.56);
    g.rotateX(Math.PI / 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const rr = ER * Math.sin(0.56);
    for (let i = 0; i < p.count; i++) uv.setXY(i, 0.5 + p.getX(i) / (2 * rr), 0.5 + p.getY(i) / (2 * rr));
    return track(g);
  })();
  const lidUpGeo = geo(new THREE.SphereGeometry(ER * 1.1, 32, 14, 0, TAU, 0, Math.PI / 2));
  const lidDnGeo = geo(new THREE.SphereGeometry(ER * 1.1, 32, 14, 0, TAU, Math.PI / 2, Math.PI / 2));
  const eyes: Eye[] = [];
  for (const s of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(s * 0.036, 0.019, 0.0765);
    face.add(eye);
    const pivot = new THREE.Group();
    eye.add(pivot);
    pivot.add(new THREE.Mesh(geo(new THREE.SphereGeometry(ER, 32, 24)), M.eyeWhite));
    pivot.add(new THREE.Mesh(irisGeo, M.iris));
    pivot.add(new THREE.Mesh(geo(new THREE.SphereGeometry(ER * 1.04, 32, 20)), M.cornea));
    const lidUp = new THREE.Mesh(lidUpGeo, M.skinPlain);
    const lidDn = new THREE.Mesh(lidDnGeo, M.skinPlain);
    eye.add(lidUp, lidDn);
    eyes.push({ s, pivot, lidUp, lidDn });
  }

  // брови
  const brows: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const pts = [new THREE.Vector3(0.012, 0.0, 0), new THREE.Vector3(0.028, 0.0048, 0), new THREE.Vector3(0.046, 0.0045, 0), new THREE.Vector3(0.06, -0.0025, 0)];
    pts.forEach((p) => {
      p.x *= s;
      p.z = surfZ(p.x, 0.047 + p.y) + 0.0022;
    });
    const b = new THREE.Mesh(geo(taperedTube(pts, (t) => (t < 0.15 ? 0.0034 : 0.0044 * (1 - t * 0.85)), 8, 16)), M.hair);
    b.position.y = 0.047;
    b.scale.y = 1.15;
    face.add(b);
    brows.push(b);
  }

  // усы с закрученными кончиками
  for (const s of [-1, 1]) {
    const zFace = surfZ(0.012, -0.05);
    const pts = [
      new THREE.Vector3(0.0, -0.0505, zFace + 0.0055),
      new THREE.Vector3(s * 0.011, -0.0535, zFace + 0.0065),
      new THREE.Vector3(s * 0.025, -0.0575, zFace + 0.0035),
      new THREE.Vector3(s * 0.04, -0.0555, zFace - 0.0045),
      new THREE.Vector3(s * 0.05, -0.0475, zFace - 0.0145),
    ];
    const mus = new THREE.Mesh(geo(taperedTube(pts, (t) => 0.0062 * (1 - t) + 0.0013, 10, 28)), M.hair);
    face.add(mus);
  }

  // рот: полость, зубы, губы (4 дуги — углы рта поднимаются улыбкой)
  const zMouth = surfZ(0, MOUTH_Y);
  const cavity = sph(1, 0.0165, 0.001, 0.004, M.cavity, 20, 10);
  cavity.position.set(0, MOUTH_Y, zMouth - 0.0008);
  face.add(cavity);
  const teeth = new THREE.Mesh(geo(new THREE.BoxGeometry(0.026, 0.0045, 0.003)), M.teeth);
  teeth.position.set(0, MOUTH_Y, zMouth - 0.0012);
  face.add(teeth);

  const lipsUp = new THREE.Group();
  const lipsDn = new THREE.Group();
  lipsUp.position.set(0, MOUTH_Y, 0);
  lipsDn.position.set(0, MOUTH_Y, 0);
  face.add(lipsUp, lipsDn);
  const lipHalves: { g: THREE.Group; s: number; low: boolean }[] = [];
  for (const low of [false, true]) {
    for (const s of [-1, 1]) {
      const xs = [0, 0.006, 0.012, 0.0175, 0.0215];
      const ys = low ? [-0.0016, -0.0033, -0.0033, -0.0018, -0.0006] : [0.0006, 0.0034, 0.0028, 0.0007, -0.0008];
      const rs = low ? [0.0036, 0.0039, 0.0035, 0.0026, 0.0016] : [0.003, 0.0034, 0.0032, 0.0025, 0.0016];
      const pts = xs.map((x, i) => new THREE.Vector3(s * x, ys[i], surfZ(x, MOUTH_Y + ys[i]) + 0.0006));
      const tube = new THREE.Mesh(geo(taperedTube(pts, (t) => rs[Math.min(4, Math.round(t * 4))] * (low ? 1.05 : 1), 10, 14)), M.lip);
      const g = new THREE.Group();
      g.add(tube);
      (low ? lipsDn : lipsUp).add(g);
      lipHalves.push({ g, s, low });
    }
  }

  // монокль с цепочкой
  const mono = new THREE.Group();
  mono.position.set(0.0395, 0.02, surfZ(0.0395, 0.02) + 0.0145);
  mono.rotation.y = 0.1;
  mono.add(new THREE.Mesh(geo(new THREE.TorusGeometry(0.0285, 0.0032, 12, 48)), M.gold));
  mono.add(new THREE.Mesh(geo(new THREE.CircleGeometry(0.0282, 32)), M.glass));
  face.add(mono);
  face.add(
    new THREE.Mesh(
      geo(
        new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3([new THREE.Vector3(0.066, 0.012, 0.098), new THREE.Vector3(0.092, -0.04, 0.085), new THREE.Vector3(0.1, -0.12, 0.06), new THREE.Vector3(0.108, -0.2, 0.05)]),
          28,
          0.0013,
          5,
        ),
      ),
      M.gold,
    ),
  );

  /* ── тени и самозатенение ── */
  root.traverse((o) => {
    const me = o as THREE.Mesh;
    if (me.isMesh && me.material !== M.glass && me.material !== M.cornea) {
      me.castShadow = true;
      me.receiveShadow = true;
    }
  });

  /* ── состояние анимации ── */
  const tailSp = [new Spring(3.2, 0.5), new Spring(3.2, 0.5)];
  const sp = {
    hyaw: new Spring(2.6, 0.8),
    hpitch: new Spring(2.8, 0.8),
    hroll: new Spring(2.2, 0.85),
    lean: new Spring(1.8, 0.9),
    sway: new Spring(1.2, 0.9),
    bow: new Spring(2.0, 0.75),
    nod: new Spring(5.5, 0.55),
    eyeYaw: new Spring(11, 0.9),
    eyePitch: new Spring(11, 0.9),
    browL: new Spring(6, 0.8),
    browR: new Spring(6, 0.8),
    smile: new Spring(3, 0.9),
    mouth: new Spring(15, 0.9),
    wide: new Spring(10, 0.9),
    round: new Spring(10, 0.9),
    lidOpen: new Spring(9, 0.85, 1),
    breath: new Spring(3, 0.9),
    shoulderLift: new Spring(2.5, 0.9),
    hip: new Spring(1.0, 0.9),
    turn: new Spring(2.0, 0.85),
    bounce: new Spring(5, 0.7),
  };
  const st = {
    w: { idle: 1, listening: 0, thinking: 0, speaking: 0, error: 0 } as Record<AlfredStatus, number>,
    blinkT: -1,
    nextBlink: 1.6,
    doubleBlink: false,
    saccade: { x: 0, y: 0, next: 1.2 },
    bowTarget: 0,
    bowUntil: 0,
    nodUntil: 0,
    nodKick: 0,
    gesture: { A: { ...BELLY } as Pose, B: { ...BELLY } as Pose, next: 0 },
    syl: 0,
    sylTarget: 0,
    sylNext: 0,
    wideT: 0,
    roundT: 0,
    jaw: 0,
    time: 0,
    idleSince: 0,
    lastMouse: { x: 0, y: 0 },
    gaze: { x: 0, y: 0 },
    walkAmt: 0,
    pace: 1,
    phase: 0,
    faceDir: 0,
  };
  const tmpPose: Pose = { th: 0, out: 0, yaw: 0, e: 0 };

  const rig: AvatarRig = {
    root,
    label: "Альфред (встроенный, v2)",
    expressive: true,
    trigger(g: AvatarGesture) {
      if (g === "bow") {
        st.bowTarget = 0.5;
        st.bowUntil = st.time + 1.3;
      } else {
        st.nodUntil = st.time + 0.35;
        st.nodKick = 1;
      }
    },
    update(c: AvatarCtx) {
      const { status } = c;
      // сглаживаем скачки времени кадра — анимация не «дёргается» при просадках FPS
      const dt = clamp(c.dt, 1 / 240, 0.05);
      const t = c.t;
      st.time = t;

      // ── веса состояний: плавные кросс-фейды вместо резких переключений
      let wsum = 0;
      for (const s of STATES) {
        st.w[s] += ((s === status ? 1 : 0) - st.w[s]) * (1 - Math.exp(-3.2 * dt));
        wsum += st.w[s];
      }
      const W = (s: AlfredStatus) => st.w[s] / (wsum || 1);

      // ── дыхание и баланс
      const breathPhase = Math.sin(t * 1.55) * 0.7 + Math.sin(t * 0.37) * 0.3;
      const br = sp.breath.step(breathPhase, dt);
      torso.scale.set(1 + br * 0.005, 1 + br * 0.008, 1 + br * 0.007);
      const lift = sp.shoulderLift.step(br * 0.012 + W("error") * 0.02 + W("listening") * 0.01, dt);
      const hip = sp.hip.step(noise(t * 0.18, 3) * 0.012, dt);
      root.position.x = hip * 0.6;

      // ── ходьба по рабочему столу: фаза шага, поворот корпуса в сторону движения, переступание ногами
      const wk = c.walk;
      st.walkAmt += ((wk?.moving ? 1 : 0) - st.walkAmt) * (1 - Math.exp(-5 * dt));
      const wa = st.walkAmt;
      if (wk?.moving) {
        st.faceDir = wk.dir;
        st.pace += (clamp(wk.pace, 0.35, 2.5) - st.pace) * (1 - Math.exp(-4 * dt));
      }
      st.phase += dt * TAU * 1.0 * Math.sqrt(st.pace) * wa;
      // корпус разворачивается в профиль (чуть меньше 90°, так походка лучше читается), в покое — к зрителю
      root.rotation.y = sp.turn.step(wk?.moving ? st.faceDir * 1.15 : 0, dt);
      const stride = 0.5 * wa * clamp(0.75 + st.pace * 0.25, 0.8, 1.15);
      for (let i = 0; i < legs.length; i++) {
        const L = legs[i];
        const ph = st.phase + (i ? Math.PI : 0);
        const fwd = Math.sin(ph); // >0: нога впереди
        const swing = Math.max(0, Math.cos(ph)); // >0: нога в воздухе, идёт вперёд
        const hipRot = -fwd * stride;
        const kneeRot = wa * (0.06 + 0.95 * Math.pow(swing, 1.3)) * (1 - Math.abs(fwd) * 0.35);
        L.hip.rotation.x = hipRot;
        L.knee.rotation.x = kneeRot;
        L.foot.rotation.x = -(hipRot + kneeRot) * 0.85 + wa * Math.max(0, -Math.cos(ph)) * 0.25; // стопа почти параллельна полу, лёгкий перекат
      }
      // вертикальное «покачивание» и переступание с ноги на ногу в покое
      const bob = sp.bounce.step(-0.011 * wa * Math.cos(2 * st.phase), dt);
      root.position.y = bob;
      tails.forEach((tl, i) => {
        const wag = tailSp[i].step(wa * (0.16 + 0.1 * Math.sin(st.phase * 2 + i)) + noise(t * 0.6, 20 + i) * 0.01, dt);
        tl.rotation.x = -0.07 - wag;
      });

      // ── поклон и кивок
      if (st.bowTarget > 0 && t > st.bowUntil) st.bowTarget = 0;
      const bow = sp.bow.step(st.bowTarget, dt);
      let nodTarget = 0;
      if (t < st.nodUntil) nodTarget = 0.16;
      const nod = sp.nod.step(nodTarget, dt);

      // ── цель взгляда
      const m = c.mouse;
      if (Math.abs(m.x - st.lastMouse.x) + Math.abs(m.y - st.lastMouse.y) > 0.01) {
        st.idleSince = t;
        st.lastMouse.x = m.x;
        st.lastMouse.y = m.y;
      }
      const wander = smoothstep(7, 11, t - st.idleSince); // давно не трогали мышь — взгляд блуждает
      let gx = lerp(m.x, noise(t * 0.22, 5) * 0.75, wander);
      let gy = lerp(m.y, noise(t * 0.17, 9) * 0.35 + 0.05, wander);
      st.gaze.x += (gx - st.gaze.x) * (1 - Math.exp(-6 * dt));
      st.gaze.y += (gy - st.gaze.y) * (1 - Math.exp(-6 * dt));
      gx = st.gaze.x;
      gy = st.gaze.y;

      // ── микросаккады
      st.saccade.next -= dt;
      if (st.saccade.next <= 0) {
        st.saccade.x = (Math.random() - 0.5) * 0.12;
        st.saccade.y = (Math.random() - 0.5) * 0.08;
        st.saccade.next = 0.8 + Math.random() * 2.6;
      }

      // ── цели головы по состояниям (смешиваются по весам)
      let tYaw = clamp(gx * 0.5, -0.55, 0.55) * 0.75 * (1 - wa * 0.65);
      let tPitch = clamp(gy * 0.3, -0.3, 0.3) * 0.75;
      let tRoll = noise(t * 0.4, 1) * 0.015;
      let lean = 0;
      let browL = 0;
      let browR = 0;
      let smile = 0.2;
      let lidTarget = 1;
      let sway = noise(t * 0.5, 2) * 0.01;

      const wl = W("listening");
      const wt = W("thinking");
      const ws = W("speaking");
      const we = W("error");
      tRoll += -0.12 * wl + 0.05 * wt + noise(t * 0.9, 4) * 0.03 * ws;
      tPitch += -0.02 * wl - 0.1 * wt + 0.08 * we;
      tYaw = tYaw * (1 - wt * 0.6) + (-0.3 + noise(t * 0.6, 8) * 0.1) * wt;
      lean += 0.06 * wl + 0.02 * ws + 0.05 * wa;
      browL += 0.5 * wl + 0.1 * wt + 0.2 * ws - 0.8 * we;
      browR += 0.5 * wl + 0.9 * wt + 0.2 * ws - 0.8 * we;
      smile += 0.15 * ws - 0.35 * we - 0.1 * wt;
      lidTarget = 1 + 0.12 * wl + 0.1 * we - 0.22 * wt;
      if (we > 0.3) tYaw += Math.sin(t * 17) * 0.13 * we; // качает головой
      sway += Math.sin(t * 22) * 0.012 * we;

      // ── речь: слоги, ширина/округление рта, кивки в такт
      let mouthTarget = 0;
      if (status === "speaking" || st.syl > 0.02) {
        st.sylNext -= dt;
        if (st.sylNext <= 0) {
          const pause = Math.random() < 0.12;
          st.sylTarget = pause ? 0 : 0.35 + Math.random() * 0.65;
          st.sylNext = pause ? 0.18 + Math.random() * 0.2 : 0.09 + Math.random() * 0.1;
          const kind = Math.random();
          st.wideT = kind < 0.35 ? 0.9 : kind < 0.65 ? 0 : 0.15;
          st.roundT = kind >= 0.35 && kind < 0.65 ? 0.9 : 0.1;
          if (!pause && Math.random() < 0.14) st.nodUntil = t + 0.14;
        }
        const speaking = status === "speaking" ? 1 : 0;
        mouthTarget = st.sylTarget * clamp(c.mouth * 2.4 + 0.25, 0, 1) * speaking;
        st.syl += (mouthTarget - st.syl) * (1 - Math.exp(-14 * dt));
      } else {
        st.syl += (0 - st.syl) * (1 - Math.exp(-14 * dt));
      }
      if (st.nodKick > 0) {
        st.nodKick = 0;
        tPitch += 0.06;
      }
      tPitch += st.syl * 0.05 + 0;

      const hy = sp.hyaw.step(tYaw, dt);
      const hp = sp.hpitch.step(tPitch, dt);
      const hr = sp.hroll.step(tRoll, dt);
      const ln = sp.lean.step(lean, dt);
      const sw = sp.sway.step(sway, dt);
      const bL = sp.browL.step(browL, dt);
      const bR = sp.browR.step(browR, dt);
      const sm = sp.smile.step(smile, dt);

      upper.rotation.x = ln + bow + nod * 0.35;
      upper.rotation.z = sw + Math.sin(st.phase * 2) * 0.012 * wa;
      upper.rotation.y = Math.sin(st.phase) * 0.1 * wa; // корпус чуть скручивается против шага
      head.rotation.set(hp - bow * 0.55 + nod * 0.7, hy, hr);

      // ── глаза: взгляд ведёт голову; поворот глаза = цель − поворот головы
      const eyeTargetYaw = clamp(gx * 0.5 + st.saccade.x - hy, -0.42, 0.42);
      const eyeTargetPitch = clamp(gy * 0.3 + st.saccade.y - hp * 0.8, -0.28, 0.28);
      const ey = sp.eyeYaw.step(eyeTargetYaw, dt);
      const ep = sp.eyePitch.step(eyeTargetPitch, dt);

      // ── моргание: быстро закрылись, медленнее открылись, иногда двойное
      st.nextBlink -= dt;
      if (st.nextBlink <= 0 && st.blinkT < 0) {
        st.blinkT = 0;
        st.doubleBlink = Math.random() < 0.18;
        st.nextBlink = 2.2 + Math.random() * 4;
      }
      let closed = 0;
      if (st.blinkT >= 0) {
        st.blinkT += dt;
        const k = st.blinkT / 0.24;
        if (k >= 1) {
          st.blinkT = -1;
          if (st.doubleBlink) {
            st.nextBlink = 0.1;
            st.doubleBlink = false;
          }
        } else {
          closed = k < 0.35 ? Math.pow(k / 0.35, 2) : 1 - Math.pow((k - 0.35) / 0.65, 1.6);
        }
      }
      const lo = sp.lidOpen.step(lidTarget, dt);
      const openUp = 0.62 * lo;
      for (const e of eyes) {
        e.pivot.rotation.set(ep, ey, 0);
        const follow = ep * 0.65; // верхнее веко следует за взглядом вниз/вверх
        const up = lerp(-openUp - follow, 0.0, closed);
        const dn = lerp(0.46 + ep * 0.2, 0.02, closed * 0.55);
        e.lidUp.rotation.x = clamp(up, -1.15, 0);
        e.lidDn.rotation.x = clamp(dn, 0, 0.4);
      }

      // брови
      brows[0].position.y = 0.047 + bL * 0.0065;
      brows[1].position.y = 0.047 + bR * 0.0065;
      brows[0].rotation.z = -(0.04 + bL * 0.1) * (we > 0.4 ? -1 : 1);
      brows[1].rotation.z = 0.04 + bR * 0.1;
      if (we > 0.4) {
        brows[0].rotation.z = 0.2 * we;
        brows[1].rotation.z = -0.2 * we;
      }

      // ── рот
      const open = sp.mouth.step(st.syl, dt);
      const wide = sp.wide.step(st.wideT * st.syl, dt);
      const round = sp.round.step(st.roundT * st.syl, dt);
      const jawDrop = open * 0.026;
      st.jaw = jawDrop;
      const arr = headPos.array as Float32Array;
      for (let k = 0; k < HD.jawIdx.length; k++) {
        const i = HD.jawIdx[k];
        const w = HD.jawW[k];
        arr[i * 3 + 1] = HD.base[i * 3 + 1] - jawDrop * w;
        arr[i * 3 + 2] = HD.base[i * 3 + 2] - jawDrop * 0.2 * w;
      }
      headPos.needsUpdate = true;
      lipsDn.position.y = MOUTH_Y - jawDrop * 0.88;
      lipsUp.position.y = MOUTH_Y + open * 0.0016;
      cavity.scale.set(0.0165 * (1 + wide * 0.12 - round * 0.35), 0.0006 + jawDrop * 0.52, 0.004);
      cavity.position.y = MOUTH_Y - jawDrop * 0.42;
      teeth.visible = jawDrop > 0.006;
      teeth.position.y = MOUTH_Y - 0.0018 + open * 0.0016;
      teeth.scale.set(1 - round * 0.35, 1 + open * 0.8, 1);
      const sx = 1 + wide * 0.14 - round * 0.28;
      for (const l of lipHalves) {
        l.g.rotation.z = l.s * sm * 0.15 * (l.low ? 0.7 : 1) * (l.s > 0 ? 1 : 1);
        l.g.scale.set(sx, 1 + round * 0.25, 1 + round * 0.5);
      }

      // ── руки: смешение поз состояний + живые жесты при речи
      st.gesture.next -= dt;
      if (st.gesture.next <= 0) {
        const r = Math.random;
        st.gesture.A = { th: -0.25 - r() * 0.5, out: 0.12 + r() * 0.34, yaw: 0.25 + r() * 0.65, e: -0.85 - r() * 0.7 };
        st.gesture.B = r() < 0.3 ? { th: -0.2 - r() * 0.35, out: 0.1 + r() * 0.25, yaw: 0.4 + r() * 0.5, e: -1.0 - r() * 0.5 } : { ...BELLY };
        st.gesture.next = 0.9 + r() * 1.3;
      }
      const poseFor = (arm: "A" | "B"): Pose => {
        tmpPose.th = tmpPose.out = tmpPose.yaw = tmpPose.e = 0;
        for (const s of STATES) {
          const w = W(s);
          if (w < 0.001) continue;
          const p = s === "speaking" ? st.gesture[arm] : statePose(s, arm);
          tmpPose.th += p.th * w;
          tmpPose.out += p.out * w;
          tmpPose.yaw += p.yaw * w;
          tmpPose.e += p.e * w;
        }
        // тончайшее «живое» подрагивание
        const k = arm === "A" ? 0 : 1.7;
        tmpPose.th += noise(t * 0.7 + k, 11) * 0.018;
        tmpPose.e += noise(t * 0.6 + k, 12) * 0.03;
        if (arm === "A" && we > 0.3) tmpPose.e += Math.sin(t * 20) * 0.05 * we;
        return tmpPose;
      };
      const driveArm = (arm: Arm, which: "A" | "B") => {
        const p = poseFor(which);
        const a = arm.sp;
        let pth = p.th;
        let pout = p.out;
        let pyaw = p.yaw;
        let pe = p.e;
        if (wa > 0.001) {
          // при ходьбе руки свободно качаются в противофазе с ногами (рука на стороне ноги — назад, когда нога впереди)
          const sw2 = Math.sin(st.phase + (arm.s < 0 ? Math.PI : 0));
          const k = wa * 0.92;
          pth = lerp(pth, REST.th - sw2 * 0.5, k);
          pout = lerp(pout, REST.out, k);
          pyaw = lerp(pyaw, 0, k);
          pe = lerp(pe, REST.e - 0.18 - Math.max(0, sw2) * 0.55, k);
        }
        const th = a.th.step(pth, dt);
        const out = a.out.step(pout, dt);
        const yaw = a.yaw.step(pyaw, dt);
        const e = a.e.step(pe, dt);
        arm.shoulder.position.y = 0.5 + lift;
        arm.shoulder.rotation.set(th, -arm.s * yaw, arm.s * out);
        arm.elbow.rotation.x = e;
        // пальцы слегка шевелятся и сгибаются сильнее при жесте
        const curl = 0.22 + (which === "A" ? ws * 0.08 : 0) + noise(t * 0.8 + arm.s, 21) * 0.05;
        arm.fingers.forEach((f, k) => {
          f.rotation.x = -(curl + k * 0.03);
          (f.children[1] as THREE.Group).rotation.x = -(0.35 + curl);
        });
      };
      driveArm(armA, "A");
      driveArm(armB, "B");

      // цвет состояния — едва заметно в монокле
      M.glass.emissive.copy(c.color);
      M.glass.emissiveIntensity = status === "error" ? 0.5 : 0.1 + ws * 0.1;
    },
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
  return rig;
}
