import { useEffect, useRef } from "react";
import { STATE_META, type AlfredStatus } from "../lib/states";
import { getBands } from "../lib/audio";

/* ───────────────── Matrix rain ───────────────── */
export function MatrixRain({ words, status }: { words: string[]; status: AlfredStatus }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ words, status });
  live.current = { words, status };

  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    let cols: number[] = [];
    const step = 22;
    const resize = () => {
      c.width = window.innerWidth;
      c.height = window.innerHeight;
      cols = Array.from({ length: Math.ceil(c.width / step) }, () => Math.random() * -40);
    };
    resize();
    window.addEventListener("resize", resize);
    let last = 0;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 60) return;
      last = now;
      const { words: w, status: s } = live.current;
      ctx.fillStyle = "rgba(3,7,18,0.14)";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = STATE_META[s].hex;
      ctx.font = "12px 'JetBrains Mono', Consolas, monospace";
      for (let i = 0; i < cols.length; i++) {
        const word = w[(i + Math.floor(cols[i])) % w.length] ?? "0";
        ctx.fillText(word, i * step, cols[i] * 18);
        if (cols[i] * 18 > c.height && Math.random() > 0.97) cols[i] = 0;
        cols[i] += 1;
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="pointer-events-none fixed inset-0 z-0 opacity-[0.22]" />;
}

/* ───────────────── Radar ───────────────── */
export function Radar({ cpu, ram, gpu, status }: { cpu: number; ram: number; gpu: number; status: AlfredStatus }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ cpu, ram, gpu, status });
  live.current = { cpu, ram, gpu, status };

  useEffect(() => {
    const c = ref.current!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const S = 150;
    c.width = S * dpr;
    c.height = S * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    const blips = Array.from({ length: 7 }, () => ({
      a: Math.random() * Math.PI * 2,
      r: 20 + Math.random() * 50,
      life: 0,
    }));
    const shown = { cpu: 0, ram: 0, gpu: 0 };
    let ang = 0;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const L = live.current;
      const col = STATE_META[L.status].hex;
      ang += 0.045 * (L.status === "thinking" ? 2.2 : 1);
      shown.cpu += (L.cpu - shown.cpu) * 0.08;
      shown.ram += (L.ram - shown.ram) * 0.08;
      shown.gpu += (L.gpu - shown.gpu) * 0.08;
      const cx = S / 2;
      ctx.clearRect(0, 0, S, S);

      // сетка
      ctx.strokeStyle = "rgba(125,211,252,0.12)";
      ctx.lineWidth = 1;
      [72, 54, 36, 18].forEach((r) => {
        ctx.beginPath();
        ctx.arc(cx, cx, r, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.beginPath();
      ctx.moveTo(cx, 3);
      ctx.lineTo(cx, S - 3);
      ctx.moveTo(3, cx);
      ctx.lineTo(S - 3, cx);
      ctx.stroke();

      // луч (конический градиент)
      const g = ctx.createConicGradient(ang - Math.PI * 0.6, cx, cx);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(0.1, col + "55");
      g.addColorStop(0.1001, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cx, 72, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cx);
      ctx.lineTo(cx + Math.cos(ang) * 72, cx + Math.sin(ang) * 72);
      ctx.stroke();

      // цели
      blips.forEach((b) => {
        const d = Math.abs(((ang - b.a) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2));
        if (d < 0.1) b.life = 1;
        if (b.life > 0) {
          ctx.fillStyle = `rgba(255,255,255,${b.life})`;
          ctx.shadowColor = col;
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(b.a) * b.r, cx + Math.sin(b.a) * b.r, 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          b.life -= 0.012;
          if (b.life <= 0) {
            b.a = Math.random() * Math.PI * 2;
            b.r = 20 + Math.random() * 50;
          }
        }
      });

      // нагрузка: дуги
      [
        { r: 68, v: shown.gpu, c: "#00e5ff" },
        { r: 60, v: shown.ram, c: "#b84dff" },
        { r: 52, v: shown.cpu, c: "#00ff88" },
      ].forEach((l) => {
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,0.07)";
        ctx.beginPath();
        ctx.arc(cx, cx, l.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = l.c;
        ctx.shadowColor = l.c;
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.arc(cx, cx, l.r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (l.v / 100));
        ctx.stroke();
        ctx.shadowBlur = 0;
      });
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} style={{ width: 150, height: 150 }} />;
}

/* ───────────────── Spectrum ───────────────── */
export function Spectrum({ status }: { status: AlfredStatus }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef(status);
  live.current = status;

  useEffect(() => {
    const c = ref.current!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 360;
    const H = 52;
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    const N = 40;
    const smooth = new Array(N).fill(0.05);
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const s = live.current;
      const bands = getBands(N, s, now / 1000);
      ctx.clearRect(0, 0, W, H);
      const col = STATE_META[s].hex;
      const bw = W / N;
      ctx.fillStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 8;
      for (let i = 0; i < N; i++) {
        smooth[i] += (bands[i] - smooth[i]) * 0.35;
        const h = Math.max(2, smooth[i] * (H / 2 - 2));
        ctx.globalAlpha = 0.55 + smooth[i] * 0.45;
        ctx.fillRect(i * bw + 1, H / 2 - h, bw - 3, h * 2);
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} style={{ width: 360, height: 52, maxWidth: "88vw" }} />;
}
