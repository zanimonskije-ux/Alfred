import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Brain, Database, Mic, Search, Zap, Send, type LucideIcon } from "lucide-react";
import type { LogLine, ModuleId, AlfredStatus } from "../lib/states";
import { STATE_META } from "../lib/states";

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`panel ${className}`}>{children}</div>;
}

/* ───────────────── Часы ───────────────── */
export function Clock() {
  const [now, setNow] = useState(new Date());
  const start = useRef(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(i);
  }, []);
  const up = Math.floor((Date.now() - start.current) / 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    <div className="mt-3 text-[11px] leading-5 tracking-widest text-sky-300/70">
      <div className="text-lg font-light tracking-[0.25em] text-white/90 tabular-nums">
        {now.toLocaleTimeString("ru-RU", { hour12: false })}
      </div>
      <div>{now.toLocaleDateString("ru-RU", { day: "2-digit", month: "long", year: "numeric" }).toUpperCase()}</div>
      <div className="tabular-nums">UPTIME {p(Math.floor(up / 3600))}:{p(Math.floor((up % 3600) / 60))}:{p(up % 60)}</div>
    </div>
  );
}

/* ───────────────── Кольца вокруг ядра ───────────────── */
export function CircleHud() {
  const ticks = Array.from({ length: 72 }, (_, i) => i);
  return (
    <svg
      viewBox="-400 -400 800 800"
      className="pointer-events-none absolute left-1/2 top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2"
      style={{ width: "min(98vmin, 860px)", height: "min(98vmin, 860px)", color: "var(--c)" }}
    >
      <defs>
        <path id="textcircle" d="M 0 -372 A 372 372 0 1 1 -0.1 -372" />
      </defs>
      <g className="spin-slow" opacity="0.5">
        <circle r="390" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 12" />
      </g>
      <g className="spin-rev" opacity="0.8">
        <circle r="350" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="90 40 10 40 200 60" opacity="0.5" />
      </g>
      <g className="spin-slow" style={{ animationDuration: "90s" }} opacity="0.55">
        {ticks.map((i) => (
          <line
            key={i}
            x1="0"
            y1={-318}
            x2="0"
            y2={i % 6 === 0 ? -302 : -310}
            stroke="currentColor"
            strokeWidth={i % 6 === 0 ? 2 : 1}
            transform={`rotate(${i * 5})`}
          />
        ))}
      </g>
      <g className="spin-slow" style={{ animationDuration: "120s" }} opacity="0.35">
        <text fill="currentColor" fontSize="11" letterSpacing="7">
          <textPath href="#textcircle">
            ALFRED NEURAL CORE ◆ MK-VII ◆ OLLAMA ◆ SILERO TTS ◆ VISION ◆ MEMORY ◆ SHELL ◆ ALFRED NEURAL CORE ◆ MK-VII ◆ OLLAMA ◆
          </textPath>
        </text>
      </g>
      {/* уголки-прицел */}
      {[0, 90, 180, 270].map((a) => (
        <g key={a} transform={`rotate(${a + 45})`} opacity="0.7">
          <path d="M -26 -396 L 0 -382 L 26 -396" fill="none" stroke="currentColor" strokeWidth="2" />
        </g>
      ))}
      <g className="pulse-soft">
        <circle r="278" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.25" />
      </g>
    </svg>
  );
}

/* ───────────────── Модули ───────────────── */
const MODS: { id: ModuleId; icon: LucideIcon; label: string }[] = [
  { id: "mic", icon: Mic, label: "VOICE" },
  { id: "brain", icon: Brain, label: "LLM" },
  { id: "search", icon: Search, label: "WEB" },
  { id: "shell", icon: Zap, label: "SHELL" },
  { id: "memory", icon: Database, label: "MEMORY" },
];

export function ModuleRail({ active }: { active: ModuleId }) {
  return (
    <div className="flex flex-col gap-3">
      {MODS.map(({ id, icon: Icon, label }) => {
        const on = id === active;
        return (
          <div key={id} className="flex items-center gap-3">
            <div className={`mod-btn ${on ? "mod-on" : ""}`}>
              <Icon size={19} strokeWidth={1.7} />
            </div>
            <span className={`hidden text-[10px] tracking-[0.25em] transition-opacity lg:block ${on ? "opacity-100" : "opacity-0"}`} style={{ color: "var(--c)" }}>
              {label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ───────────────── Лог ───────────────── */
export function LogFeed({ logs }: { logs: LogLine[] }) {
  return (
    <Panel className="w-64 p-3">
      <div className="mb-2 flex items-center justify-between text-[10px] tracking-[0.3em] text-sky-300/70">
        <span>SYS.LOG</span>
        <span className="blink" style={{ color: "var(--c)" }}>●</span>
      </div>
      <div className="flex min-h-[132px] flex-col justify-end gap-0.5 text-[11px]">
        {logs.length === 0 && <div className="text-sky-200/30">…</div>}
        {logs.map((l) => (
          <div key={l.id} className="log-in flex gap-2 whitespace-nowrap">
            <span className="text-sky-300/40 tabular-nums">{l.time}</span>
            <span style={{ color: STATE_META[l.state].hex }}>{l.msg}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/* ───────────────── Терминал ───────────────── */
const CHIPS = ["Привет, Альфред", "Найди погоду на завтра", "Запусти сборку проекта", "Запомни: купить кофе"];

export function Terminal({
  text,
  textId,
  status,
  onSend,
}: {
  text: string;
  textId: number;
  status: AlfredStatus;
  onSend: (s: string) => void;
}) {
  const [shown, setShown] = useState("");
  const [fade, setFade] = useState(false);
  const [val, setVal] = useState("");

  useEffect(() => {
    setFade(true);
    let iv: number | undefined;
    const to = window.setTimeout(() => {
      setFade(false);
      setShown("");
      let k = 0;
      iv = window.setInterval(() => {
        k += 1;
        setShown(text.slice(0, k));
        if (k >= text.length) clearInterval(iv);
      }, 18);
    }, 160);
    return () => {
      clearTimeout(to);
      clearInterval(iv);
    };
  }, [textId, text]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!val.trim()) return;
    onSend(val);
    setVal("");
  };

  return (
    <div className="pointer-events-auto w-[min(820px,94vw)]">
      <Panel className="px-5 py-4">
        <div className="mb-2 flex items-center justify-between text-[10px] tracking-[0.3em] text-sky-300/60">
          <span>ALFRED://TERMINAL</span>
          <span style={{ color: "var(--c)" }}>{STATE_META[status].short}</span>
        </div>
        <div
          className={`min-h-[56px] text-[15px] leading-relaxed text-sky-50 transition-all duration-200 ${fade ? "scale-[0.98] opacity-10" : "opacity-100"}`}
        >
          <span style={{ color: shown.startsWith("›") ? "#c4b5fd" : undefined }}>{shown}</span>
          <span className="cursor" />
        </div>
        <form onSubmit={submit} className="mt-3 flex items-center gap-2 border-t border-white/10 pt-3">
          <span style={{ color: "var(--c)" }} className="text-sm">
            ›
          </span>
          <input
            value={val}
            onChange={(e) => setVal(e.target.value)}
            placeholder="Введите команду для Альфреда…"
            className="min-w-0 flex-1 bg-transparent text-sm text-sky-100 outline-none placeholder:text-sky-200/30"
          />
          <button type="submit" className="hud-btn !px-3 !py-1.5" aria-label="Отправить">
            <Send size={14} />
          </button>
        </form>
        <div className="mt-3 hidden flex-wrap gap-2 sm:flex">
          {CHIPS.map((c) => (
            <button key={c} type="button" onClick={() => onSend(c)} className="chip">
              {c}
            </button>
          ))}
        </div>
      </Panel>
    </div>
  );
}

/* ───────────────── Заставка загрузки ───────────────── */
const BOOT = [
  "INIT CORE.............. OK",
  "LOAD OLLAMA LLM........ OK",
  "MOUNT SILERO TTS....... OK",
  "VISION_SCREEN.......... OK",
  "MEMORY.JSON............ OK",
  "GTX 1650 Ti CUDA....... OK",
];

export function BootScreen({ onDone }: { onDone: () => void }) {
  const [n, setN] = useState(0);
  const [out, setOut] = useState(false);
  useEffect(() => {
    const iv = setInterval(() => setN((v) => Math.min(v + 1, BOOT.length)), 260);
    const t1 = setTimeout(() => setOut(true), 2100);
    const t2 = setTimeout(onDone, 2700);
    return () => {
      clearInterval(iv);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [onDone]);
  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#030712] transition-opacity duration-500 ${out ? "pointer-events-none opacity-0" : "opacity-100"}`}
    >
      <div className="boot-title text-3xl font-light tracking-[0.6em] text-cyan-300 sm:text-5xl">ALFRED</div>
      <div className="mt-2 text-xs tracking-[0.5em] text-cyan-200/50">MK-VII // NEURAL INTERFACE</div>
      <div className="mt-10 h-[1px] w-64 overflow-hidden bg-white/10">
        <div className="h-full bg-cyan-300 shadow-[0_0_12px_#22d3ee] transition-all duration-300" style={{ width: `${(n / BOOT.length) * 100}%` }} />
      </div>
      <div className="mt-6 h-28 text-[11px] leading-5 tracking-widest text-cyan-200/70">
        {BOOT.slice(0, n).map((l) => (
          <div key={l} className="log-in">
            {l}
          </div>
        ))}
      </div>
    </div>
  );
}

