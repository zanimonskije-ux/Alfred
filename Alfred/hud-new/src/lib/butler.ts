import * as THREE from "three";
import { clamp, damp, type AvatarCtx, type AvatarGesture, type AvatarRig } from "./avatarCore";
import type { AlfredStatus } from "./states";

/**
 * Встроенная 3D-модель Альфреда — британский дворецкий.
 * Собрана процедурно из примитивов (никаких внешних файлов), поэтому работает
 * мгновенно и без интернета. Анимации: дыхание, моргание, слежение за курсором,
 * липсинк рта, жесты рук под каждое состояние ядра, поклон при приветствии.
 */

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

const lerpPose = (a: Pose, b: Pose, k: number): Pose => ({
  th: a.th + (b.th - a.th) * k,
  out: a.out + (b.out - a.out) * k,
  yaw: a.yaw + (b.yaw - a.yaw) * k,
  e: a.e + (b.e - a.e) * k,
});

function poses(status: AlfredStatus, t: number): { A: Pose; B: Pose } {
  switch (status) {
    case "listening":
      return { A: BELLY, B: lerpPose(EAR, { ...EAR, e: EAR.e - 0.12, out: EAR.out + 0.05 }, 0.5 + 0.5 * Math.sin(t * 2.2)) };
    case "thinking":
      return { A: { ...BELLY, th: -0.2, yaw: 1.15, e: -1.6 }, B: { ...CHIN, e: CHIN.e + Math.sin(t * 1.4) * 0.05 } };
    case "speaking":
      return {
        A: {
          th: -0.5 + Math.sin(t * 2.1) * 0.15,
          out: 0.28,
          yaw: 0.45 + Math.sin(t * 1.7) * 0.2,
          e: -1.2 + Math.sin(t * 3.1) * 0.28,
        },
        B: BELLY,
      };
    case "error":
      return { A: { ...ERR, e: ERR.e + Math.sin(t * 22) * 0.06 }, B: { ...ERR, e: ERR.e + Math.sin(t * 22 + 1) * 0.06 } };
    default:
      return { A: BELLY, B: { ...REST, th: REST.th + Math.sin(t * 0.9) * 0.02 } };
  }
}

/** линейная интерполяция по таблице ключей */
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
  const n = 14;
  for (let i = 0; i <= n; i++) {
    const y = y0 + ((y1 - y0) * i) / n;
    pts.push(new THREE.Vector2(torsoR(y) * grow, y));
  }
  return new THREE.LatheGeometry(pts, 40, phiStart, phiLen);
}

export function createButler(): AvatarRig {
  const root = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const mat = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...o });
    disposables.push(m);
    return m;
  };
  const geo = <T extends THREE.BufferGeometry>(g: T) => {
    disposables.push(g);
    return g;
  };

  const M = {
    coat: mat(0x1b212b, { roughness: 0.5, metalness: 0.15 }),
    vest: mat(0x44566b, { roughness: 0.35, metalness: 0.3 }),
    shirt: mat(0xf0f5f9, { roughness: 0.75 }),
    pants: mat(0x151a22, { roughness: 0.6 }),
    skin: mat(0xeabd9f, { roughness: 0.65 }),
    hair: mat(0xe3e8ee, { roughness: 0.9, side: THREE.DoubleSide }),
    tie: mat(0xc0132f, { roughness: 0.35 }),
    glove: mat(0xffffff, { roughness: 0.7 }),
    shoe: mat(0x08090c, { roughness: 0.2, metalness: 0.4 }),
    gold: mat(0xe0b94a, { roughness: 0.25, metalness: 0.9 }),
    eye: mat(0xffffff, { roughness: 0.3 }),
    iris: mat(0x0a1520, { roughness: 0.2, emissive: 0x00ff88, emissiveIntensity: 1.1 }),
    mouth: mat(0x5a1a22, { roughness: 0.6 }),
    glass: new THREE.MeshBasicMaterial({ color: 0x66e8ff, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }),
  };
  disposables.push(M.glass);

  const sph = (r: number, sx = 1, sy = 1, sz = 1, m: THREE.Material = M.skin) => {
    const me = new THREE.Mesh(geo(new THREE.SphereGeometry(r, 28, 20)), m);
    me.scale.set(sx, sy, sz);
    return me;
  };
  const cyl = (rt: number, rb: number, h: number, m: THREE.Material) =>
    new THREE.Mesh(geo(new THREE.CylinderGeometry(rt, rb, h, 20)), m);

  // ─────────── ноги ───────────
  const HIP = 0.92;
  for (const s of [-1, 1]) {
    const leg = cyl(0.078, 0.062, 0.9, M.pants);
    leg.position.set(s * 0.088, 0.47, 0);
    root.add(leg);
    const shoe = sph(0.085, 1, 0.55, 2.0, M.shoe);
    shoe.position.set(s * 0.088, 0.045, 0.065);
    root.add(shoe);
  }

  // ─────────── верхняя часть тела (вращается от бёдер) ───────────
  const upper = new THREE.Group();
  upper.position.y = HIP;
  root.add(upper);

  const torso = new THREE.Group();
  upper.add(torso);

  const coat = new THREE.Mesh(
    geo(new THREE.LatheGeometry(Array.from({ length: 15 }, (_, i) => new THREE.Vector2(torsoR((0.6 * i) / 14), (0.6 * i) / 14)), 44)),
    M.coat,
  );
  coat.scale.set(1.3, 1, 0.8);
  torso.add(coat);

  const vest = new THREE.Mesh(geo(torsoSlice(0.0, 0.4, 1.012, -0.66, 1.32)), M.vest);
  vest.scale.set(1.3, 1, 0.8);
  torso.add(vest);
  const shirt = new THREE.Mesh(geo(torsoSlice(0.3, 0.57, 1.02, -0.34, 0.68)), M.shirt);
  shirt.scale.set(1.3, 1, 0.8);
  torso.add(shirt);

  // пуговицы жилета
  for (const y of [0.06, 0.15, 0.24]) {
    const b = sph(0.009, 1, 1, 1, M.gold);
    b.position.set(0, y, torsoR(y) * 0.8 * 1.03);
    torso.add(b);
  }
  // фалды фрака
  for (const s of [-1, 1]) {
    const tail = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.075, 0.045, 0.62, 4, 1)), M.coat);
    tail.scale.set(1.0, 1, 0.35);
    tail.rotation.y = Math.PI / 4;
    tail.position.set(s * 0.075, -0.28, -0.1);
    tail.rotation.x = -0.07;
    torso.add(tail);
  }
  // шея и воротник
  const neck = cyl(0.048, 0.054, 0.12, M.skin);
  neck.position.y = 0.62;
  torso.add(neck);
  const collar = new THREE.Mesh(geo(new THREE.TorusGeometry(0.062, 0.017, 10, 28)), M.shirt);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.585;
  torso.add(collar);

  // галстук-бабочка
  const bow = new THREE.Group();
  bow.position.set(0, 0.56, 0.085);
  for (const s of [-1, 1]) {
    const wing = new THREE.Mesh(geo(new THREE.ConeGeometry(0.03, 0.06, 14)), M.tie);
    wing.rotation.z = (s * -Math.PI) / 2;
    wing.position.x = s * 0.03;
    wing.scale.z = 0.5;
    bow.add(wing);
  }
  bow.add(sph(0.012, 1, 1, 1, M.tie));
  torso.add(bow);

  // ─────────── руки ───────────
  interface Arm {
    s: number;
    shoulder: THREE.Group;
    elbow: THREE.Group;
    cur: Pose;
  }
  const makeArm = (s: number): Arm => {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.272, 0.5, 0);
    shoulder.rotation.order = "YXZ";
    shoulder.add(sph(0.054, 1, 1, 1, M.coat));
    const ua = cyl(0.05, 0.043, 0.32, M.coat);
    ua.position.y = -0.16;
    shoulder.add(ua);
    const elbow = new THREE.Group();
    elbow.position.y = -0.32;
    elbow.add(sph(0.046, 1, 1, 1, M.coat));
    const fa = cyl(0.043, 0.036, 0.27, M.coat);
    fa.position.y = -0.135;
    elbow.add(fa);
    const cuff = cyl(0.04, 0.04, 0.035, M.shirt);
    cuff.position.y = -0.265;
    elbow.add(cuff);
    const hand = sph(0.043, 0.85, 1.35, 0.65, M.glove);
    hand.position.y = -0.325;
    elbow.add(hand);
    const thumb = sph(0.016, 0.8, 1.5, 0.8, M.glove);
    thumb.position.set(-s * 0.03, -0.3, 0.015);
    elbow.add(thumb);
    shoulder.add(elbow);
    torso.add(shoulder);
    return { s, shoulder, elbow, cur: { ...REST } };
  };
  const armA = makeArm(-1);
  const armB = makeArm(1);

  // ─────────── голова ───────────
  const head = new THREE.Group();
  head.position.set(0, 0.665, 0);
  torso.add(head);
  const H = 0.13; // центр головы относительно шарнира

  const skull = sph(1, 0.106, 0.134, 0.114);
  skull.position.y = H;
  head.add(skull);
  const jaw = sph(1, 0.084, 0.09, 0.09);
  jaw.position.set(0, H - 0.085, 0.022);
  head.add(jaw);
  for (const s of [-1, 1]) {
    const ear = sph(0.024, 0.45, 1, 0.8);
    ear.position.set(s * 0.106, H, -0.004);
    head.add(ear);
  }
  const nose = sph(0.021, 0.85, 1.25, 1.35);
  nose.position.set(0, H - 0.014, 0.113);
  head.add(nose);

  // глаза (радужка светится цветом состояния)
  const eyes: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(s * 0.043, H + 0.022, 0.097);
    const white = sph(0.02, 1, 0.8, 0.55, M.eye);
    const iris = sph(0.0105, 1, 1, 0.6, M.iris);
    iris.position.z = 0.0105;
    g.add(white, iris);
    head.add(g);
    eyes.push(g);
  }
  // брови
  const brows: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(geo(new THREE.BoxGeometry(0.052, 0.011, 0.014)), M.hair);
    b.position.set(s * 0.045, H + 0.058, 0.103);
    b.rotation.z = s * -0.12;
    head.add(b);
    brows.push(b);
  }
  // монокль с цепочкой
  const mono = new THREE.Group();
  mono.position.set(0.043, H + 0.022, 0.118);
  const ring = new THREE.Mesh(geo(new THREE.TorusGeometry(0.03, 0.0035, 8, 32)), M.gold);
  const lens = new THREE.Mesh(geo(new THREE.CircleGeometry(0.03, 24)), M.glass);
  mono.add(ring, lens);
  head.add(mono);
  const chain = new THREE.Mesh(
    geo(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(0.07, H - 0.005, 0.115),
          new THREE.Vector3(0.1, H - 0.07, 0.105),
          new THREE.Vector3(0.11, H - 0.15, 0.085),
        ]),
        16,
        0.0014,
        5,
      ),
    ),
    M.gold,
  );
  head.add(chain);
  // усы
  for (const s of [-1, 1]) {
    const mu = sph(1, 0.032, 0.0115, 0.017, M.hair);
    mu.position.set(s * 0.024, H - 0.05, 0.113);
    mu.rotation.z = s * 0.28;
    head.add(mu);
  }
  // рот
  const mouth = sph(1, 0.017, 0.004, 0.008, M.mouth);
  mouth.position.set(0, H - 0.073, 0.109);
  head.add(mouth);

  // причёска: макушка + затылок/виски с «проёмом» для лица
  const crown = new THREE.Mesh(geo(new THREE.SphereGeometry(1, 36, 14, 0, Math.PI * 2, 0, 0.78)), M.hair);
  crown.scale.set(0.113, 0.142, 0.122);
  crown.position.y = H + 0.002;
  head.add(crown);
  const sides = new THREE.Mesh(geo(new THREE.SphereGeometry(1, 36, 14, Math.PI / 2 + 1.0, Math.PI * 2 - 2.0, 0.7, 0.95)), M.hair);
  sides.scale.set(0.113, 0.142, 0.122);
  sides.position.y = H + 0.002;
  head.add(sides);

  // ─────────── состояние анимации ───────────
  const st = {
    blink: 0,
    nextBlink: 2,
    bow: 0,
    bowT: -1,
    bowAmp: 0,
    nod: 0,
    nodT: -1,
    mouth: 0,
    hx: 0,
    hy: 0,
    hz: 0,
    lean: 0,
    browL: 0,
    browR: 0,
    sway: 0,
  };

  const rig: AvatarRig = {
    root,
    label: "Альфред (встроенный)",
    expressive: true,
    trigger(g: AvatarGesture) {
      if (g === "bow") {
        st.bowT = 0;
        st.bowAmp = 0.5;
      } else {
        st.nodT = 0;
      }
    },
    update(c: AvatarCtx) {
      const { t, dt, status } = c;

      // дыхание
      const br = Math.sin(t * 1.7);
      torso.scale.set(1 + br * 0.006, 1 + br * 0.01, 1 + br * 0.008);

      // поклон / кивок
      let bowV = 0;
      if (st.bowT >= 0) {
        st.bowT += dt;
        const k = st.bowT / 2.4;
        if (k >= 1) st.bowT = -1;
        else bowV = Math.sin(Math.PI * Math.min(1, k * 1.15)) * st.bowAmp * (k < 0.5 ? 1 : 1);
      }
      let nodV = 0;
      if (st.nodT >= 0) {
        st.nodT += dt;
        const k = st.nodT / 0.7;
        if (k >= 1) st.nodT = -1;
        else nodV = Math.sin(Math.PI * k) * 0.14;
      }

      // целевые значения головы
      let tx = clamp(c.mouse.y * 0.28, -0.3, 0.3);
      let ty = clamp(c.mouse.x * 0.5, -0.55, 0.55);
      let tz = 0;
      let lean = 0;
      let bL = 0;
      let bR = 0;
      let sway = Math.sin(t * 0.6) * 0.012;
      if (status === "listening") {
        tz = -0.13;
        tx -= 0.02;
        lean = 0.06;
        bL = 0.5;
        bR = 0.5;
      } else if (status === "thinking") {
        ty = -0.32 + Math.sin(t * 0.8) * 0.08;
        tx = -0.14;
        tz = 0.06;
        bR = 1;
        bL = 0.1;
      } else if (status === "speaking") {
        tx += Math.sin(t * 5.6) * 0.03 * (0.4 + c.mouth);
        ty += Math.sin(t * 2.3) * 0.05;
        tz = Math.sin(t * 1.9) * 0.04;
        bL = 0.25 + c.mouth * 0.5;
        bR = 0.25 + c.mouth * 0.4;
      } else if (status === "error") {
        ty = Math.sin(t * 24) * 0.17;
        tx = 0.1;
        bL = -0.9;
        bR = -0.9;
        sway = Math.sin(t * 30) * 0.015;
      }
      st.hx = damp(st.hx, tx, 7, dt);
      st.hy = damp(st.hy, ty, 7, dt);
      st.hz = damp(st.hz, tz, 6, dt);
      st.lean = damp(st.lean, lean, 4, dt);
      st.sway = damp(st.sway, sway, 8, dt);
      st.browL = damp(st.browL, bL, 10, dt);
      st.browR = damp(st.browR, bR, 10, dt);

      upper.rotation.x = st.lean + bowV + nodV * 0.35;
      upper.rotation.z = st.sway;
      head.rotation.set(st.hx - bowV * 0.55 + nodV * 0.7, st.hy, st.hz);

      // моргание
      st.nextBlink -= dt;
      if (st.nextBlink <= 0) {
        st.blink = 0.001;
        st.nextBlink = 2 + Math.random() * 3.5;
      }
      let eyeOpen = 1;
      if (st.blink > 0) {
        st.blink += dt;
        const k = st.blink / 0.16;
        eyeOpen = k < 0.5 ? 1 - k * 2 : (k - 0.5) * 2;
        if (k >= 1) st.blink = 0;
        eyeOpen = clamp(eyeOpen, 0.08, 1);
      }
      if (status === "thinking") eyeOpen = Math.min(eyeOpen, 0.75);
      eyes.forEach((e) => (e.scale.y = eyeOpen));
      brows[0].position.y = H + 0.058 + st.browL * 0.012;
      brows[1].position.y = H + 0.058 + st.browR * 0.012;
      brows[0].rotation.z = -0.12 - (status === "error" ? -0.35 : 0) * -1 + st.browL * 0.05;
      brows[1].rotation.z = 0.12 + (status === "error" ? -0.35 : 0) * -1 - st.browR * 0.05;

      // рот
      st.mouth = damp(st.mouth, c.mouth, 22, dt);
      mouth.scale.set(0.017 + st.mouth * 0.004, 0.004 + st.mouth * 0.021, 0.008);
      mouth.position.y = H - 0.073 - st.mouth * 0.008;
      jaw.position.y = H - 0.085 - st.mouth * 0.006;

      // свечение радужки
      M.iris.emissive.copy(c.color);
      M.iris.emissiveIntensity = status === "error" ? 1.8 : status === "thinking" ? 1.0 + Math.sin(t * 12) * 0.4 : 1.1;

      // руки
      const P = poses(status, t);
      const apply = (arm: Arm, p: Pose) => {
        const k = 1 - Math.exp(-7 * dt);
        arm.cur.th += (p.th - arm.cur.th) * k;
        arm.cur.out += (p.out - arm.cur.out) * k;
        arm.cur.yaw += (p.yaw - arm.cur.yaw) * k;
        arm.cur.e += (p.e - arm.cur.e) * k;
        arm.shoulder.rotation.set(arm.cur.th, -arm.s * arm.cur.yaw, arm.s * arm.cur.out);
        arm.elbow.rotation.x = arm.cur.e;
      };
      apply(armA, P.A);
      apply(armB, P.B);
    },
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
  return rig;
}
