import { useEffect, useRef } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { STATE_META, type AlfredStatus } from "../lib/states";
import { getLevel } from "../lib/audio";

interface Props {
  status: AlfredStatus;
  pulse: number;
  flash: number;
}

const particleVert = /* glsl */ `
uniform float uTime, uFlash, uLevel, uThink, uErr, uPx;
attribute float aRand;
varying float vA;
void main(){
  vec3 p = position;
  vec3 n = normalize(p);
  float wave = sin(p.y*3.0 + uTime*1.6)*0.5 + sin(p.x*4.0 - uTime*1.3)*0.5;
  float disp = 0.035*wave;
  disp += uLevel * 0.55 * (0.5 + 0.5*sin(uTime*9.0 + p.y*5.0 + aRand*6.0));
  disp += uFlash * 0.4;
  disp += uThink * 0.07 * sin(uTime*11.0 + aRand*40.0);
  disp += uErr * (aRand - 0.5) * 0.5;
  p += n * disp;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = (2.2 + aRand*2.6 + uFlash*3.0 + uLevel*2.0) * uPx * (6.0 / -mv.z);
  float depth = clamp(1.5 - (-mv.z - 4.0)/3.6, 0.2, 1.0);
  vA = (0.45 + 0.55*aRand) * depth;
  gl_Position = projectionMatrix * mv;
}`;

const particleFrag = /* glsl */ `
uniform vec3 uColor;
varying float vA;
void main(){
  float d = length(gl_PointCoord - 0.5);
  if(d > 0.5) discard;
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(uColor * (0.8 + a), a * vA);
}`;

const lineVert = /* glsl */ `
attribute float aT;
attribute float aSeed;
varying float vT;
varying float vSeed;
void main(){
  vT = aT; vSeed = aSeed;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const lineFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uTime, uSpeed, uBoost;
varying float vT;
varying float vSeed;
void main(){
  float ph = fract(uTime * 0.35 * uSpeed + vSeed);
  float p = smoothstep(0.16, 0.0, abs(vT - ph));
  float a = 0.10 + p * (0.85 + uBoost);
  gl_FragColor = vec4(uColor * (0.7 + p * 1.5), a);
}`;

const nodeVert = /* glsl */ `
uniform float uTime, uPx;
attribute float aRand;
varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float tw = 0.6 + 0.4*sin(uTime*2.5 + aRand*20.0);
  gl_PointSize = (9.0 + aRand*8.0) * tw * uPx * (6.0 / -mv.z);
  vA = tw;
  gl_Position = projectionMatrix * mv;
}`;

const nodeFrag = /* glsl */ `
uniform vec3 uColor;
varying float vA;
void main(){
  float d = length(gl_PointCoord - 0.5);
  if(d > 0.5) discard;
  float core = smoothstep(0.14, 0.0, d);
  float halo = smoothstep(0.5, 0.0, d) * 0.5;
  gl_FragColor = vec4(mix(uColor, vec3(1.0), core), (core + halo) * vA);
}`;

const fresnelVert = /* glsl */ `
varying vec3 vN; varying vec3 vV;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const fresnelFrag = /* glsl */ `
uniform vec3 uColor; uniform float uPow, uInt;
varying vec3 vN; varying vec3 vV;
void main(){
  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), uPow);
  gl_FragColor = vec4(uColor * f * uInt, f * uInt);
}`;

export default function Core3D({ status, pulse, flash }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const live = useRef({ status, pulse, flash, lastFlash: flash });
  live.current.status = status;
  live.current.pulse = pulse;
  live.current.flash = flash;

  useEffect(() => {
    THREE.ColorManagement.enabled = false; // шейдеры ядра работают в «сыром» sRGB
    const mount = mountRef.current!;
    const px = Math.min(window.devicePixelRatio || 1, 2);

    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(px);
    renderer.setClearColor(0x000000, 1);
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    camera.position.z = 7.2;

    const cur = new THREE.Color(STATE_META.idle.hex);
    const target = new THREE.Color(STATE_META.idle.hex);
    const U = {
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uLevel: { value: 0 },
      uThink: { value: 0 },
      uErr: { value: 0 },
      uPx: { value: px },
      uColor: { value: cur },
      uSpeed: { value: 1 },
      uBoost: { value: 0 },
    };

    const rig = new THREE.Group();
    const grp = new THREE.Group();
    rig.add(grp);
    scene.add(rig);

    // ───── Частицы-сфера (Fibonacci)
    const N = 2600;
    const pPos = new Float32Array(N * 3);
    const pRand = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const ph = Math.acos(-1 + (2 * i) / N);
      const th = Math.sqrt(N * Math.PI) * ph;
      const r = 1.85;
      pPos[i * 3] = r * Math.cos(th) * Math.sin(ph);
      pPos[i * 3 + 1] = r * Math.sin(th) * Math.sin(ph);
      pPos[i * 3 + 2] = r * Math.cos(ph);
      pRand[i] = Math.random();
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute("aRand", new THREE.BufferAttribute(pRand, 1));
    const pMat = new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: particleVert,
      fragmentShader: particleFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    grp.add(new THREE.Points(pGeo, pMat));

    // ───── Нейросеть с бегущими импульсами
    const nodes: THREE.Vector3[] = [];
    for (let i = 0; i < 70; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      v.multiplyScalar(0.35 + Math.pow(Math.random(), 0.6) * 1.1);
      nodes.push(v);
    }
    const lPos: number[] = [];
    const lT: number[] = [];
    const lSeed: number[] = [];
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++)
        if (nodes[i].distanceTo(nodes[j]) < 0.75) {
          const s = Math.random();
          lPos.push(nodes[i].x, nodes[i].y, nodes[i].z, nodes[j].x, nodes[j].y, nodes[j].z);
          lT.push(0, 1);
          lSeed.push(s, s);
        }
    const lGeo = new THREE.BufferGeometry();
    lGeo.setAttribute("position", new THREE.Float32BufferAttribute(lPos, 3));
    lGeo.setAttribute("aT", new THREE.Float32BufferAttribute(lT, 1));
    lGeo.setAttribute("aSeed", new THREE.Float32BufferAttribute(lSeed, 1));
    const lMat = new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: lineVert,
      fragmentShader: lineFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    grp.add(new THREE.LineSegments(lGeo, lMat));

    const nGeo = new THREE.BufferGeometry().setFromPoints(nodes);
    nGeo.setAttribute("aRand", new THREE.BufferAttribute(Float32Array.from(nodes.map(() => Math.random())), 1));
    const nMat = new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: nodeVert,
      fragmentShader: nodeFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    grp.add(new THREE.Points(nGeo, nMat));

    // ───── Ядро: каркас + свечение Френеля
    const coreWire = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.5, 1),
      new THREE.MeshBasicMaterial({ color: cur, wireframe: true, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending }),
    );
    grp.add(coreWire);
    const coreInner = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.28, 0),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending }),
    );
    grp.add(coreInner);

    const glowMat = new THREE.ShaderMaterial({
      uniforms: { uColor: U.uColor, uPow: { value: 2.2 }, uInt: { value: 1.1 } },
      vertexShader: fresnelVert,
      fragmentShader: fresnelFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    grp.add(new THREE.Mesh(new THREE.SphereGeometry(0.85, 48, 48), glowMat));
    const shellMat = new THREE.ShaderMaterial({
      uniforms: { uColor: U.uColor, uPow: { value: 3.0 }, uInt: { value: 0.55 } },
      vertexShader: fresnelVert,
      fragmentShader: fresnelFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    grp.add(new THREE.Mesh(new THREE.SphereGeometry(1.95, 64, 64), shellMat));

    // ───── Орбитальные кольца
    const ringMats: THREE.MeshBasicMaterial[] = [];
    const rings = [2.35, 2.7, 3.05].map((r, k) => {
      const mat = new THREE.MeshBasicMaterial({
        color: cur,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55 - k * 0.1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      ringMats.push(mat);
      const m = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.02 + k * 0.006, 160), mat);
      m.rotation.x = 1.1 + k * 0.45;
      m.rotation.y = k * 0.5;
      grp.add(m);
      return m;
    });

    // риски на кольце
    const tickPts: number[] = [];
    for (let i = 0; i < 180; i++) {
      const a = (i / 180) * Math.PI * 2;
      const len = i % 15 === 0 ? 0.18 : i % 5 === 0 ? 0.1 : 0.05;
      tickPts.push(Math.cos(a) * 3.3, Math.sin(a) * 3.3, 0, Math.cos(a) * (3.3 + len), Math.sin(a) * (3.3 + len), 0);
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute("position", new THREE.Float32BufferAttribute(tickPts, 3));
    const tickMat = new THREE.LineBasicMaterial({ color: cur, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending });
    const ticks = new THREE.LineSegments(tickGeo, tickMat);
    ticks.rotation.x = 1.35;
    ticks.rotation.y = 0.3;
    grp.add(ticks);

    // ───── Орбитальный пояс частиц
    const BN = 500;
    const bPos = new Float32Array(BN * 3);
    for (let i = 0; i < BN; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 2.6 + Math.random() * 0.9;
      bPos[i * 3] = Math.cos(a) * r;
      bPos[i * 3 + 1] = (Math.random() - 0.5) * 0.12;
      bPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute("position", new THREE.BufferAttribute(bPos, 3));
    const bMat = new THREE.PointsMaterial({
      color: cur,
      size: 0.04,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const belt = new THREE.Points(bGeo, bMat);
    belt.rotation.x = 0.35;
    belt.rotation.z = -0.25;
    rig.add(belt);

    // ───── Звёздная пыль
    const SN = 900;
    const sPos = new Float32Array(SN * 3);
    for (let i = 0; i < SN; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      v.multiplyScalar(12 + Math.random() * 25);
      sPos.set([v.x, v.y, v.z], i * 3);
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
    const stars = new THREE.Points(
      sGeo,
      new THREE.PointsMaterial({ color: 0x7dd3fc, size: 0.06, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    scene.add(stars);

    // ───── Ударные волны
    const waveMats: THREE.MeshBasicMaterial[] = [];
    const waves = Array.from({ length: 5 }, () => {
      const mat = new THREE.MeshBasicMaterial({
        color: cur,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      waveMats.push(mat);
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.98, 1, 128), mat);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, mat, start: -10 };
    });
    let waveIdx = 0;
    const spawnWave = (t: number, delay = 0) => {
      const w = waves[waveIdx++ % waves.length];
      w.start = t + delay;
    };

    // ───── Постобработка
    const composer = new EffectComposer(renderer);
    composer.setPixelRatio(px);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 1.0, 0.65, 0.08);
    composer.addPass(bloom);

    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.position.z = camera.aspect < 0.8 ? 7.2 / Math.max(camera.aspect, 0.5) * 0.78 : 7.2;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // ───── Мышь → параллакс
    const mouse = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      mouse.x = (e.clientX / window.innerWidth - 0.5) * 2;
      mouse.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove);

    // ───── Цикл
    const clock = new THREE.Clock();
    let t = 0;
    let level = 0;
    let think = 0;
    let err = 0;
    let flashV = 0;
    let speed = 1;
    let lastWave = 0;
    let raf = 0;

    const loop = () => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(clock.getDelta(), 0.05);
      const L = live.current;
      t += dt;

      target.set(STATE_META[L.status].hex);
      cur.lerp(target, 0.07);

      speed += (L.pulse - speed) * 0.05;
      think += ((L.status === "thinking" ? 1 : 0) - think) * 0.06;
      err += ((L.status === "error" ? 1 : 0) - err) * 0.15;
      const lv = L.status === "speaking" || L.status === "listening" ? getLevel(L.status, t) : 0;
      level += (lv - level) * 0.18;

      if (L.flash !== L.lastFlash) {
        L.lastFlash = L.flash;
        flashV = 1;
        spawnWave(t);
        spawnWave(t, 0.18);
        spawnWave(t, 0.36);
      }
      flashV = Math.max(0, flashV - dt * 1.4);
      if (L.status === "speaking" && t - lastWave > 1.1) {
        lastWave = t;
        spawnWave(t);
      }

      U.uTime.value = t;
      U.uFlash.value = flashV;
      U.uLevel.value = level * (L.status === "listening" ? 0.5 : 0.5);
      U.uThink.value = think;
      U.uErr.value = err;
      U.uSpeed.value = speed * (1 + think * 1.5);
      U.uBoost.value = think * 0.5 + level;

      ringMats.forEach((m) => m.color.copy(cur));
      tickMat.color.copy(cur);
      bMat.color.copy(cur);
      waveMats.forEach((m) => m.color.copy(cur));

      grp.rotation.y += dt * 0.35 * speed;
      grp.rotation.x = Math.sin(t * 0.3) * 0.12;
      rings.forEach((r, k) => {
        r.rotation.z += dt * (k % 2 ? 1 : -1) * (0.6 + k * 0.25) * speed;
      });
      ticks.rotation.z -= dt * 0.25 * speed;
      belt.rotation.y += dt * 0.12 * speed;
      stars.rotation.y += dt * 0.012;
      stars.rotation.x += dt * 0.004;

      coreWire.rotation.x += dt * 0.7 * speed;
      coreWire.rotation.y += dt * 0.9 * speed;
      coreInner.rotation.x -= dt * 1.2;
      coreInner.rotation.z += dt * 0.8;
      const beat = 1 + Math.sin(t * 2.2 * speed) * 0.08 + flashV * 0.5 + level * 0.7 + err * Math.random() * 0.4;
      coreWire.scale.setScalar(beat);
      coreInner.scale.setScalar(beat * (1 + think * 0.2 * Math.sin(t * 14)));
      glowMat.uniforms.uInt.value = 1.0 + flashV * 1.5 + level * 1.2 + think * 0.4;
      shellMat.uniforms.uInt.value = 0.5 + flashV * 0.9 + level * 0.6;

      waves.forEach((w) => {
        const age = t - w.start;
        if (age >= 0 && age < 2) {
          const k = age / 2;
          w.mesh.visible = true;
          w.mesh.scale.setScalar(1.9 + k * 3.8);
          w.mat.opacity = (1 - k) * (1 - k) * 0.7;
        } else w.mesh.visible = false;
      });

      // параллакс
      rig.rotation.y += (mouse.x * 0.35 - rig.rotation.y) * 0.04;
      rig.rotation.x += (mouse.y * 0.22 - rig.rotation.x) * 0.04;
      camera.position.x += (mouse.x * 0.25 - camera.position.x) * 0.03;
      camera.position.y += (-mouse.y * 0.18 - camera.position.y) * 0.03;
      camera.lookAt(0, 0, 0);

      bloom.strength = 0.85 + flashV * 0.9 + level * 0.8 + err * 0.5;

      composer.render();
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose?.();
      });
      composer.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  return <div ref={mountRef} className="core-canvas absolute inset-0" />;
}
