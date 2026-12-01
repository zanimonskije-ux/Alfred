import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import { clamp, damp, type AvatarCtx, type AvatarGesture, type AvatarRig } from "./avatarCore";

/**
 * Загрузка пользовательских моделей: VRM (аниме-аватары, VRoid и т.п.) и обычные GLB/GLTF.
 * Для VRM работают: поза «руки опущены», дыхание, слежение за курсором, моргание,
 * липсинк (viseme «aa»), эмоции под состояния ядра, жесты рук.
 */

const TARGET_HEIGHT = 1.78;

function fitToHeight(obj: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  if (size.y > 0) {
    const k = TARGET_HEIGHT / size.y;
    obj.scale.multiplyScalar(k);
  }
  const b2 = new THREE.Box3().setFromObject(obj);
  const c = b2.getCenter(new THREE.Vector3());
  obj.position.x -= c.x;
  obj.position.z -= c.z;
  obj.position.y -= b2.min.y;
}

function disposeTree(o: THREE.Object3D) {
  o.traverse((n) => {
    const m = n as THREE.Mesh;
    m.geometry?.dispose?.();
    const mt = m.material as THREE.Material | THREE.Material[] | undefined;
    const list = Array.isArray(mt) ? mt : mt ? [mt] : [];
    list.forEach((x) => {
      Object.values(x).forEach((v) => {
        if (v instanceof THREE.Texture) v.dispose();
      });
      x.dispose();
    });
  });
}

function makeLoader() {
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  return loader;
}

export async function loadModelRig(url: string, label: string): Promise<AvatarRig> {
  const gltf = await makeLoader().loadAsync(url);
  const vrm: VRM | undefined = gltf.userData.vrm;
  return vrm ? buildVrmRig(vrm, label) : buildStaticRig(gltf.scene, label);
}

/* ───────────── обычный GLB: показываем, слегка «оживляем» ───────────── */
function buildStaticRig(scene: THREE.Object3D, label: string): AvatarRig {
  const root = new THREE.Group();
  root.add(scene);
  fitToHeight(scene);
  let bow = -1;
  return {
    root,
    label,
    expressive: false,
    trigger(g) {
      if (g === "bow") bow = 0;
    },
    update(c) {
      const k = c.status === "speaking" ? 1 + c.mouth * 0.02 : 1 + Math.sin(c.t * 1.7) * 0.004;
      root.scale.setScalar(k);
      root.rotation.y = damp(root.rotation.y, c.mouse.x * 0.35, 4, c.dt);
      let b = 0;
      if (bow >= 0) {
        bow += c.dt;
        if (bow > 2) bow = -1;
        else b = Math.sin((Math.PI * bow) / 2) * 0.3;
      }
      root.rotation.x = b;
    },
    dispose() {
      disposeTree(scene);
    },
  };
}

/* ───────────── VRM ───────────── */
interface BonePose {
  x: number;
  y: number;
  z: number;
}

function buildVrmRig(vrm: VRM, label: string): AvatarRig {
  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  VRMUtils.combineSkeletons(vrm.scene);
  VRMUtils.rotateVRM0(vrm); // VRM 0.x смотрит в -Z, поворачиваем лицом к камере
  vrm.scene.traverse((o) => (o.frustumCulled = false));

  const root = new THREE.Group();
  root.add(vrm.scene);
  fitToHeight(vrm.scene);

  const h = vrm.humanoid;
  const bone = (n: Parameters<typeof h.getNormalizedBoneNode>[0]) => h.getNormalizedBoneNode(n);
  const B = {
    spine: bone("spine"),
    chest: bone("chest") ?? bone("spine"),
    neck: bone("neck"),
    head: bone("head"),
    lUA: bone("leftUpperArm"),
    rUA: bone("rightUpperArm"),
    lLA: bone("leftLowerArm"),
    rLA: bone("rightLowerArm"),
    lHand: bone("leftHand"),
    rHand: bone("rightHand"),
  };

  // цель взгляда
  const lookTarget = new THREE.Object3D();
  root.add(lookTarget);
  if (vrm.lookAt) vrm.lookAt.target = lookTarget;

  const exp = vrm.expressionManager;
  const setExp = (name: string, v: number) => {
    if (exp?.getExpression(name)) exp.setValue(name, v);
  };

  // текущие значения костей (сглаживаются)
  type K = "lUA" | "rUA" | "lLA" | "rLA";
  const cur: Record<K, BonePose> = {
    lUA: { x: 0, y: 0, z: -1.2 },
    rUA: { x: 0, y: 0, z: 1.2 },
    lLA: { x: 0, y: -0.2, z: 0 },
    rLA: { x: 0, y: 0.2, z: 0 },
  };
  const tgt = (c: AvatarCtx): Record<K, BonePose> => {
    const t = c.t;
    // базовая поза: руки опущены вдоль тела (Т-поза → вниз)
    let l = { ua: { x: 0, y: -0.08, z: -1.2 }, la: { x: 0, y: -0.25, z: 0 } };
    let r = { ua: { x: 0, y: 0.08, z: 1.2 }, la: { x: 0, y: 0.25, z: 0 } };
    const belly = (s: number) => ({ ua: { x: 0, y: s * -0.45, z: s * -1.05 }, la: { x: 0, y: s * -1.55, z: 0 } });
    if (c.status === "listening") {
      l = belly(1);
      r = { ua: { x: 0, y: 0.55, z: 1.0 }, la: { x: 0, y: 1.9, z: 0 } };
    } else if (c.status === "thinking") {
      l = belly(1);
      r = { ua: { x: 0, y: 0.7, z: 0.95 }, la: { x: 0, y: 2.15, z: 0 } };
    } else if (c.status === "speaking") {
      l = {
        ua: { x: 0, y: -0.5 + Math.sin(t * 2.1) * 0.12, z: -0.95 },
        la: { x: 0, y: -1.1 + Math.sin(t * 3.1) * 0.3, z: 0 },
      };
      r = belly(-1);
    } else if (c.status === "error") {
      l = { ua: { x: 0, y: -0.4, z: -0.8 }, la: { x: 0, y: -1.5 + Math.sin(t * 22) * 0.06, z: 0 } };
      r = { ua: { x: 0, y: 0.4, z: 0.8 }, la: { x: 0, y: 1.5 + Math.sin(t * 22) * 0.06, z: 0 } };
    } else {
      l = belly(1);
    }
    return { lUA: l.ua, lLA: l.la, rUA: r.ua, rLA: r.la };
  };

  let blinkT = 2;
  let blink = 0;
  let bowT = -1;
  let nodT = -1;
  let mouth = 0;
  let hx = 0;
  let hy = 0;

  return {
    root,
    label,
    expressive: true,
    trigger(g: AvatarGesture) {
      if (g === "bow") bowT = 0;
      else nodT = 0;
    },
    update(c: AvatarCtx) {
      const { t, dt } = c;

      // руки
      const T = tgt(c);
      (Object.keys(cur) as K[]).forEach((k) => {
        cur[k].x = damp(cur[k].x, T[k].x, 7, dt);
        cur[k].y = damp(cur[k].y, T[k].y, 7, dt);
        cur[k].z = damp(cur[k].z, T[k].z, 7, dt);
      });
      const setB = (n: THREE.Object3D | null, p: BonePose) => {
        if (!n) return;
        n.rotation.order = "ZYX";
        n.rotation.set(p.x, p.y, p.z);
      };
      setB(B.lUA, cur.lUA);
      setB(B.rUA, cur.rUA);
      setB(B.lLA, cur.lLA);
      setB(B.rLA, cur.rLA);

      // дыхание, поклон, кивок
      const br = Math.sin(t * 1.7) * 0.012;
      let bowV = 0;
      if (bowT >= 0) {
        bowT += dt;
        if (bowT > 2.4) bowT = -1;
        else bowV = Math.sin(Math.PI * Math.min(1, (bowT / 2.4) * 1.15)) * 0.5;
      }
      let nodV = 0;
      if (nodT >= 0) {
        nodT += dt;
        if (nodT > 0.7) nodT = -1;
        else nodV = Math.sin((Math.PI * nodT) / 0.7) * 0.12;
      }
      const lean = c.status === "listening" ? 0.05 : 0;
      if (B.spine) B.spine.rotation.set(br + bowV * 0.6 + lean, 0, 0);
      if (B.chest && B.chest !== B.spine) B.chest.rotation.set(br * 0.5 + bowV * 0.4, 0, 0);

      // голова
      let tx = clamp(c.mouse.y * 0.25, -0.25, 0.25);
      let ty = clamp(c.mouse.x * 0.45, -0.5, 0.5);
      let tz = 0;
      if (c.status === "listening") tz = -0.1;
      if (c.status === "thinking") {
        ty = -0.3;
        tx = -0.12;
      }
      if (c.status === "speaking") tx += Math.sin(t * 5.6) * 0.03 * (0.4 + c.mouth);
      if (c.status === "error") ty = Math.sin(t * 24) * 0.17;
      hx = damp(hx, tx, 7, dt);
      hy = damp(hy, ty, 7, dt);
      if (B.neck) B.neck.rotation.set((hx - bowV * 0.4) * 0.4, hy * 0.4, tz * 0.4);
      if (B.head) B.head.rotation.set(hx * 0.6 - bowV * 0.3 + nodV, hy * 0.6, tz * 0.6);

      // взгляд
      lookTarget.position.set(c.mouse.x * 0.9, 1.55 - c.mouse.y * 0.5, 2.2);

      // мимика
      blinkT -= dt;
      if (blinkT <= 0) {
        blink = 0.0001;
        blinkT = 2 + Math.random() * 3.5;
      }
      let bv = 0;
      if (blink > 0) {
        blink += dt;
        const k = blink / 0.17;
        bv = k < 0.5 ? k * 2 : 2 - k * 2;
        if (k >= 1) blink = 0;
      }
      mouth = damp(mouth, c.mouth, 22, dt);
      setExp("blink", clamp(bv, 0, 1));
      setExp("aa", clamp(mouth, 0, 1) * 0.9);
      setExp("happy", c.status === "idle" ? 0.25 : 0);
      setExp("angry", c.status === "error" ? 0.7 : 0);
      setExp("surprised", c.status === "listening" ? 0.15 : 0);

      vrm.update(dt);
    },
    dispose() {
      disposeTree(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
    },
  };
}
