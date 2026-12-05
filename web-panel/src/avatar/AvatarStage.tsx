"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { STATE_META, type AlfredStatus } from "./states";
import { clamp, type AvatarRig } from "./avatarCore";
import { createButler } from "./butler";

export type AvatarMode = "full" | "bust";

interface Props {
  status: AlfredStatus;
  /** 0..1 — «энергия речи», например всплеск на каждый пришедший токен или громкость голоса */
  levelRef?: { current: number };
  mode?: AvatarMode;
  className?: string;
}

/**
 * Сцена с Альфредом: студийный свет + карта окружения для реалистичных отражений,
 * мягкие тени, кинематографичная тональная коррекция, цветной контровой свет по состоянию.
 */
export default function AvatarStage({ status, levelRef, mode = "full", className }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const live = useRef({ status, mode });
  live.current.status = status;
  live.current.mode = mode;
  const levelLive = useRef(levelRef);
  levelLive.current = levelRef;

  useEffect(() => {
    const mount = mountRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new RoomEnvironment();
    const envTex = pmrem.fromScene(envScene, 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.55;

    const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 40);

    const cur = new THREE.Color(STATE_META.idle.hex);
    const target = new THREE.Color(STATE_META.idle.hex);

    scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x1a1f2b, 0.45));
    const key = new THREE.DirectionalLight(0xfff0e0, 2.7);
    key.position.set(1.8, 2.8, 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -1.4;
    key.shadow.camera.right = 1.4;
    key.shadow.camera.top = 2.4;
    key.shadow.camera.bottom = -0.4;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 9;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.012;
    key.shadow.radius = 3;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xb9d0ff, 0.7);
    fill.position.set(-2.6, 1.4, 2.4);
    scene.add(fill);
    const rimL = new THREE.DirectionalLight(cur, 3.2);
    rimL.position.set(-2.6, 2.2, -2.4);
    scene.add(rimL);
    const rimR = new THREE.DirectionalLight(cur, 2.4);
    rimR.position.set(2.8, 1.6, -2.2);
    scene.add(rimR);

    // пол: только тень + мягкое свечение цветом состояния
    const floor = new THREE.Mesh(new THREE.CircleGeometry(3, 48), new THREE.ShadowMaterial({ opacity: 0.45 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const glowCanvas = document.createElement("canvas");
    glowCanvas.width = glowCanvas.height = 128;
    {
      const g = glowCanvas.getContext("2d")!;
      const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, "rgba(255,255,255,0.9)");
      gr.addColorStop(0.5, "rgba(255,255,255,0.22)");
      gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, 128, 128);
    }
    const glowTex = new THREE.CanvasTexture(glowCanvas);
    const glowMat = new THREE.MeshBasicMaterial({ map: glowTex, color: cur, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending });
    const glow = new THREE.Mesh(new THREE.CircleGeometry(1.5, 48), glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.002;
    scene.add(glow);

    const figure = new THREE.Group();
    scene.add(figure);
    const rig: AvatarRig = createButler();
    figure.add(rig.root);

    // камера: плавно «подъезжает» при смене режима
    const cam = { cy: 0.98, half: 1.12, halfW: 0.85, px: 0 };
    const camTarget = { cy: 0.98, half: 1.12 };
    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    const mouse = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      mouse.x = (e.clientX / window.innerWidth - 0.5) * 2;
      mouse.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove);
    const onDbl = () => rig.trigger("bow");
    mount.addEventListener("dblclick", onDbl);

    const clock = new THREE.Clock();
    let t = 0;
    let raf = 0;
    let mouthLevel = 0;
    let visible = true;
    const io = new IntersectionObserver((en) => (visible = en[0]?.isIntersecting ?? true));
    io.observe(mount);
    // первое приветствие — лёгкий кивок
    const hello = window.setTimeout(() => rig.trigger("bow"), 700);

    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) {
        clock.getDelta();
        return;
      }
      const dt = Math.min(clock.getDelta(), 0.05);
      t += dt;
      const L = live.current;

      target.set(STATE_META[L.status].hex);
      cur.lerp(target, 1 - Math.exp(-4 * dt));
      rimL.color.copy(cur);
      rimR.color.copy(cur);
      glowMat.color.copy(cur);
      glowMat.opacity = 0.28 + (L.status === "speaking" ? 0.12 : 0) + (L.status === "thinking" ? 0.06 * Math.sin(t * 5) : 0);

      // уровень речи: берём извне и сглаживаем (затухание, чтобы рот не дёргался)
      const ext = levelLive.current?.current ?? 0;
      mouthLevel += (ext - mouthLevel) * (1 - Math.exp(-(ext > mouthLevel ? 22 : 7) * dt));
      if (levelLive.current) levelLive.current.current = Math.max(0, levelLive.current.current - dt * 2.2);
      const mouth = L.status === "speaking" ? clamp(mouthLevel, 0, 1) : 0;

      rig.update({ t, dt, status: L.status, mouth, mouse, color: cur });

      // плавная камера
      if (L.mode === "bust") {
        camTarget.cy = 1.62;
        camTarget.half = 0.42;
      } else {
        camTarget.cy = 0.98;
        camTarget.half = 1.12;
      }
      const k = 1 - Math.exp(-4 * dt);
      cam.cy += (camTarget.cy - cam.cy) * k;
      cam.half += (camTarget.half - cam.half) * k;
      const th = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const d = Math.max(cam.half / th, cam.halfW / (th * camera.aspect));
      // лёгкий «параллакс» камеры от курсора
      cam.px += (mouse.x * 0.08 - cam.px) * (1 - Math.exp(-2.5 * dt));
      camera.position.set(cam.px, cam.cy + 0.1, d);
      camera.lookAt(0, cam.cy, 0);

      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(hello);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
      mount.removeEventListener("dblclick", onDbl);
      rig.dispose();
      envTex.dispose();
      pmrem.dispose();
      glowTex.dispose();
      glowMat.dispose();
      floor.geometry.dispose();
      glow.geometry.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={mountRef} className={className ?? "relative h-full w-full"} />;
}
