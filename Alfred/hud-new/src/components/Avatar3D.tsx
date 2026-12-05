import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { STATE_META, type AlfredStatus } from "../lib/states";
import { getLevel } from "../lib/audio";
import { clamp, type AvatarRig, type WalkState } from "../lib/avatarCore";
import { createButler } from "../lib/butler";
import { loadModelRig } from "../lib/modelLoader";

export interface AvatarModelRef {
  url: string;
  label: string;
}

export interface AvatarInfo {
  label: string;
  loading: boolean;
  expressive: boolean;
  error?: string;
}

interface Props {
  status: AlfredStatus;
  flash: number;
  /** режим рабочего стола: прозрачный фон, без платформы и частиц, в полный рост */
  overlay?: boolean;
  model?: AvatarModelRef | null;
  onInfo?: (i: AvatarInfo) => void;
  /** (только overlay) курсор над видимой частью модели — для «сквозных кликов» */
  onHit?: (hit: boolean) => void;
  /** (только overlay) состояние ходьбы — Electron обновляет объект, сцена читает его каждый кадр */
  walk?: { current: WalkState };
  /** мини-режим: камера плавно наезжает на голову и плечи */
  bust?: boolean;
}

interface SceneApi {
  setRig(r: AvatarRig): void;
  removeRig(r: AvatarRig): void;
  bow(): void;
}

const glowTexture = () => {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, "rgba(255,255,255,0.95)");
  gr.addColorStop(0.45, "rgba(255,255,255,0.28)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  return tex;
};

export default function Avatar3D({ status, flash, overlay = false, model, onInfo, onHit, walk, bust = false }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<SceneApi | null>(null);
  const live = useRef({ status, flash, lastFlash: flash, bust, walk });
  live.current.status = status;
  live.current.flash = flash;
  live.current.bust = bust;
  live.current.walk = walk;
  const cb = useRef({ onInfo, onHit });
  cb.current = { onInfo, onHit };

  /* ───────── сцена ───────── */
  useEffect(() => {
    THREE.ColorManagement.enabled = true;
    const mount = mountRef.current!;
    // ноутбучная GTX 1650 Ti: на рабочем столе хватает 1.5× — картинка чёткая, а нагрузка на GPU заметно ниже
    const px = Math.min(window.devicePixelRatio || 1, overlay ? 1.5 : 2);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(px);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // карта окружения: реалистичные отражения на коже, золоте, лаке
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.55;
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);

    const cur = new THREE.Color(STATE_META.idle.hex);
    const target = new THREE.Color(STATE_META.idle.hex);

    // свет
    scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x1a1f2b, 0.45));
    const key = new THREE.DirectionalLight(0xfff1e0, 2.6);
    key.position.set(1.6, 2.6, 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(overlay ? 1024 : 2048, overlay ? 1024 : 2048);
    key.shadow.camera.left = -1.4;
    key.shadow.camera.right = 1.4;
    key.shadow.camera.top = 2.4;
    key.shadow.camera.bottom = -0.4;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 9;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    scene.add(key);
    // пол принимает мягкую тень от фигуры
    const floorShadow = new THREE.Mesh(new THREE.CircleGeometry(3, 48), new THREE.ShadowMaterial({ opacity: 0.4 }));
    floorShadow.rotation.x = -Math.PI / 2;
    floorShadow.position.y = 0.001;
    floorShadow.receiveShadow = true;
    scene.add(floorShadow);
    const fill = new THREE.DirectionalLight(0xa9c8ff, 0.8);
    fill.position.set(-2.4, 1.2, 2.2);
    scene.add(fill);
    const rimL = new THREE.DirectionalLight(cur, 3.4);
    rimL.position.set(-2.6, 2.2, -2.4);
    scene.add(rimL);
    const rimR = new THREE.DirectionalLight(cur, 2.6);
    rimR.position.set(2.8, 1.6, -2.2);
    scene.add(rimR);
    const under = new THREE.PointLight(cur, 1.2, 3.2, 1.6);
    under.position.set(0, 0.08, 0.5);
    scene.add(under);

    const figure = new THREE.Group();
    scene.add(figure);

    // тень под ногами
    const glow = glowTexture();
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.62, 40),
      new THREE.MeshBasicMaterial({ map: glow, color: 0x000000, transparent: true, opacity: overlay ? 0.5 : 0.7, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.002;
    scene.add(shadow);

    // голографическая платформа
    const deco = new THREE.Group();
    deco.visible = !overlay;
    scene.add(deco);
    const addMats: THREE.Material[] = [];
    const addMat = (o: THREE.MeshBasicMaterialParameters) => {
      const m = new THREE.MeshBasicMaterial({
        color: cur,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        ...o,
      });
      addMats.push(m);
      return m;
    };
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.25, 64), addMat({ map: glow, opacity: 0.55 }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.004;
    deco.add(disc);
    const ringGeos: THREE.BufferGeometry[] = [];
    const rings = [0.68, 0.92, 1.2].map((r, k) => {
      const g = new THREE.RingGeometry(r, r + 0.012 + k * 0.004, 120);
      ringGeos.push(g);
      const m = new THREE.Mesh(g, addMat({ opacity: 0.8 - k * 0.2 }));
      m.rotation.x = -Math.PI / 2;
      m.position.y = 0.006 + k * 0.001;
      deco.add(m);
      return m;
    });
    const tickPts: number[] = [];
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * Math.PI * 2;
      const len = i % 10 === 0 ? 0.1 : i % 5 === 0 ? 0.06 : 0.03;
      tickPts.push(Math.cos(a) * 1.3, 0, Math.sin(a) * 1.3, Math.cos(a) * (1.3 + len), 0, Math.sin(a) * (1.3 + len));
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute("position", new THREE.Float32BufferAttribute(tickPts, 3));
    const tickMat = new THREE.LineBasicMaterial({ color: cur, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    const ticks = new THREE.LineSegments(tickGeo, tickMat);
    ticks.position.y = 0.008;
    deco.add(ticks);

    // сканирующее кольцо, бегущее по фигуре
    const scanGeo = new THREE.TorusGeometry(0.62, 0.006, 6, 80);
    const scanMat = addMat({ opacity: 0.5 });
    const scan = new THREE.Mesh(scanGeo, scanMat);
    scan.rotation.x = Math.PI / 2;
    deco.add(scan);

    // частицы, поднимающиеся вокруг
    const PN = 240;
    const pPos = new Float32Array(PN * 3);
    const pSeed = new Float32Array(PN);
    for (let i = 0; i < PN; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.55 + Math.random() * 0.85;
      pPos[i * 3] = Math.cos(a) * r;
      pPos[i * 3 + 1] = Math.random() * 2.3;
      pPos[i * 3 + 2] = Math.sin(a) * r;
      pSeed[i] = Math.random();
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
    const pMat = new THREE.PointsMaterial({ color: cur, size: 0.022, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, map: glow });
    const particles = new THREE.Points(pGeo, pMat);
    deco.add(particles);

    // ───── кадрирование
    const full = { cy: overlay ? 1.1 : 0.98, half: overlay ? 1.28 : 1.12, halfW: overlay ? 0.62 : 0.85 };
    const bustFrame = { cy: 1.56, half: 0.34, halfW: 0.3 }; // голова и плечи
    const frame = { ...full };
    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const th = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const d = Math.max(frame.half / th, frame.halfW / (th * camera.aspect));
      camera.position.set(0, frame.cy + 0.12, d);
      camera.lookAt(0, frame.cy, 0);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // ───── ввод
    const mouse = { x: 0, y: 0 };
    const hitReq = { x: 0, y: 0, pending: false };
    const onMove = (e: PointerEvent) => {
      mouse.x = (e.clientX / window.innerWidth - 0.5) * 2;
      mouse.y = (e.clientY / window.innerHeight - 0.5) * 2;
      if (cb.current.onHit) {
        const r = renderer.domElement.getBoundingClientRect();
        hitReq.x = e.clientX - r.left;
        hitReq.y = e.clientY - r.top;
        hitReq.pending = true;
      }
    };
    window.addEventListener("pointermove", onMove);
    let rig: AvatarRig | null = null;
    const onDbl = () => rig?.trigger("bow");
    window.addEventListener("dblclick", onDbl);

    apiRef.current = {
      setRig(r) {
        if (rig) figure.remove(rig.root);
        rig = r;
        figure.add(r.root);
      },
      removeRig(r) {
        figure.remove(r.root);
        if (rig === r) rig = null;
      },
      bow() {
        rig?.trigger("bow");
      },
    };

    // ───── цикл
    const clock = new THREE.Clock();
    let t = 0;
    let raf = 0;
    let lastHit = false;
    const pix = new Uint8Array(4);
    let lastRender = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const L = live.current;
      // На рабочем столе Альфред в покое рисуется 30 раз в секунду, а когда идёт/говорит/думает — 60:
      // видеокарта остаётся свободной для игр и браузера, а движение не страдает.
      if (overlay) {
        const active = L.status !== "idle" || !!L.walk?.current.moving;
        const now = performance.now();
        if (now - lastRender < (active ? 14 : 31)) return;
        lastRender = now;
      }
      const dt = Math.min(clock.getDelta(), 0.05);
      t += dt;

      // плавный переход между полным ростом и мини-режимом
      const ft = L.bust ? bustFrame : full;
      const dF = Math.abs(ft.cy - frame.cy) + Math.abs(ft.half - frame.half) + Math.abs(ft.halfW - frame.halfW);
      if (dF > 0.0005) {
        const k = 1 - Math.exp(-7 * dt);
        frame.cy += (ft.cy - frame.cy) * k;
        frame.half += (ft.half - frame.half) * k;
        frame.halfW += (ft.halfW - frame.halfW) * k;
        resize();
      }

      if (L.flash !== L.lastFlash) {
        L.lastFlash = L.flash;
        rig?.trigger("nod");
      }

      target.set(STATE_META[L.status].hex);
      cur.lerp(target, 1 - Math.exp(-5 * dt));
      rimL.color.copy(cur);
      rimR.color.copy(cur);
      under.color.copy(cur);
      under.intensity = 1.0 + (L.status === "speaking" ? 0.8 : 0) + (L.status === "error" ? Math.random() * 1.5 : 0);
      addMats.forEach((m) => (m as THREE.MeshBasicMaterial).color.copy(cur));
      tickMat.color.copy(cur);
      pMat.color.copy(cur);

      // липсинк: огибающая речи × «слоги»
      let mouth = 0;
      if (L.status === "speaking") {
        const lv = getLevel("speaking", t);
        mouth = clamp(lv * 2.2, 0, 1) * (0.5 + 0.5 * Math.abs(Math.sin(t * 10.5 + Math.sin(t * 2.7) * 2)));
      }

      rig?.update({ t, dt, status: L.status, mouth, mouse, color: cur, walk: L.walk?.current });

      if (!overlay) {
        const sp = L.status === "thinking" ? 2.4 : L.status === "error" ? 3 : 1;
        rings.forEach((r, k) => (r.rotation.z += dt * (k % 2 ? 0.4 : -0.3) * sp));
        ticks.rotation.y += dt * 0.2 * sp;
        const k = (t * 0.28 * sp) % 1;
        scan.position.y = k * 2.05;
        scanMat.opacity = Math.sin(Math.PI * k) * 0.55;
        const arr = pGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < PN; i++) {
          arr[i * 3 + 1] += dt * (0.08 + pSeed[i] * 0.22) * sp;
          if (arr[i * 3 + 1] > 2.3) arr[i * 3 + 1] = 0;
        }
        pGeo.attributes.position.needsUpdate = true;
        disc.scale.setScalar(1 + (L.status === "speaking" ? 0.04 * Math.sin(t * 9) : 0));
      }

      renderer.render(scene, camera);

      // «сквозные клики»: читаем альфу пикселя под курсором сразу после рендера
      if (hitReq.pending && cb.current.onHit) {
        hitReq.pending = false;
        const gl = renderer.getContext();
        const x = Math.floor(hitReq.x * px);
        const y = Math.floor(renderer.domElement.height - hitReq.y * px);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pix);
        const hit = pix[3] > 12;
        if (hit !== lastHit) {
          lastHit = hit;
          cb.current.onHit(hit);
        }
      }
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("dblclick", onDbl);
      apiRef.current = null;
      if (rig) figure.remove((rig as AvatarRig).root);
      glow.dispose();
      envTex.dispose();
      pmrem.dispose();
      shadow.geometry.dispose();
      (shadow.material as THREE.Material).dispose();
      disc.geometry.dispose();
      ringGeos.forEach((g) => g.dispose());
      tickGeo.dispose();
      tickMat.dispose();
      scanGeo.dispose();
      pGeo.dispose();
      pMat.dispose();
      addMats.forEach((m) => m.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      mount.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay]);

  /* ───────── смена модели ───────── */
  const url = model?.url ?? "";
  const label = model?.label ?? "";
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    let cancelled = false;
    let rig: AvatarRig | null = null;
    (async () => {
      let err: string | undefined;
      if (url) {
        cb.current.onInfo?.({ label, loading: true, expressive: false });
        try {
          rig = await loadModelRig(url, label);
        } catch (e) {
          err = "Не удалось загрузить модель: " + (e instanceof Error ? e.message : String(e));
          console.error(e);
        }
      }
      if (!rig) rig = createButler();
      if (cancelled) {
        rig.dispose();
        return;
      }
      api.setRig(rig);
      rig.trigger("bow");
      cb.current.onInfo?.({ label: rig.label, loading: false, expressive: rig.expressive, error: err });
    })();
    return () => {
      cancelled = true;
      if (rig) {
        api.removeRig(rig);
        rig.dispose();
      }
    };
  }, [url, label, overlay]);

  return <div ref={mountRef} className="avatar-canvas absolute inset-0" />;
}
