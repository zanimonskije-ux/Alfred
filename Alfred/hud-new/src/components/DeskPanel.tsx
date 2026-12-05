import { useCallback, useEffect, useRef, useState } from "react";
import { Footprints, Minimize2, Monitor, MousePointer2, Square } from "lucide-react";
import { Panel } from "./Hud";

type Roam = "off" | "floor" | "free" | "follow";

interface DeskSettings {
  roam: Roam;
  scale: number;
  mini: boolean;
  speed: number;
  running?: boolean;
}

const MODES: { id: Roam; label: string; icon: typeof Square }[] = [
  { id: "off", label: "СТОИТ", icon: Square },
  { id: "floor", label: "ПО НИЗУ", icon: Footprints },
  { id: "free", label: "ПО ЭКРАНУ", icon: Monitor },
  { id: "follow", label: "ЗА МЫШЬЮ", icon: MousePointer2 },
];

/** Настройки «Альфред на рабочем столе»: прогулки, размер, мини-режим. Те же, что в правом клике по Альфреду и в голосе. */
export default function DeskPanel() {
  const [s, setS] = useState<DeskSettings | null>(null);
  const [msg, setMsg] = useState("");
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/overlay/settings");
      setS((await r.json()) as DeskSettings);
    } catch {
      setS(null);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(load, 4000);
    return () => window.clearInterval(id);
  }, [load]);

  const save = (patch: Partial<DeskSettings>) => {
    setS((old) => (old ? { ...old, ...patch } : old)); // сразу показываем, не ждём сервер
    clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      try {
        await fetch("/api/overlay/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      } catch {
        setMsg("Нужен запущенный alfred.py");
      }
    }, 120);
  };

  const launch = async () => {
    setMsg("Запускаю…");
    try {
      const r = await fetch("/api/overlay", { method: "POST" });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      setMsg(j.ok ? "Альфред вышел на рабочий стол" : (j.error ?? "Не удалось запустить"));
    } catch {
      setMsg("Нужен запущенный alfred.py");
    }
    setTimeout(() => setMsg(""), 4500);
  };

  if (!s) {
    return <Panel className="w-[250px] p-3 text-[10px] tracking-[0.18em] text-sky-300/60">РАБОЧИЙ СТОЛ · нет связи с alfred.py</Panel>;
  }

  return (
    <Panel className="w-[250px] p-3 text-[10px] tracking-[0.18em]">
      <div className="mb-2 flex items-center justify-between text-sky-300/60">
        <span>РАБОЧИЙ СТОЛ</span>
        <span className={s.running ? "text-emerald-400" : "text-amber-300"}>{s.running ? "● НА ЭКРАНЕ" : "○ НЕ ЗАПУЩЕН"}</span>
      </div>

      <button className="hud-btn w-full !justify-center !py-1.5" onClick={launch}>
        <Monitor size={12} /> ВЫЙТИ НА РАБОЧИЙ СТОЛ
      </button>

      <div className="mt-3 text-sky-300/50">ПРОГУЛКИ</div>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        {MODES.map((m) => (
          <button
            key={m.id}
            className={`hud-btn !justify-center !px-1 !py-1.5 ${s.roam === m.id ? "!bg-white/15 !text-white" : ""}`}
            onClick={() => save({ roam: m.id })}
          >
            <m.icon size={11} /> {m.label}
          </button>
        ))}
      </div>

      <label className="mt-3 block text-sky-300/50">
        РАЗМЕР · {Math.round(s.scale * 100)} %
        <input
          type="range"
          min={25}
          max={160}
          step={5}
          value={Math.round(s.scale * 100)}
          onChange={(e) => save({ scale: Number(e.target.value) / 100, mini: false })}
          className="mt-1 w-full accent-cyan-300"
        />
      </label>
      <label className="mt-2 block text-sky-300/50">
        СКОРОСТЬ ШАГА · ×{s.speed.toFixed(1)}
        <input
          type="range"
          min={3}
          max={30}
          step={1}
          value={Math.round(s.speed * 10)}
          onChange={(e) => save({ speed: Number(e.target.value) / 10 })}
          className="mt-1 w-full accent-cyan-300"
        />
      </label>

      <button className={`hud-btn mt-2 w-full !justify-center !py-1.5 ${s.mini ? "!bg-white/15 !text-white" : ""}`} onClick={() => save({ mini: !s.mini })}>
        <Minimize2 size={12} /> МИНИ-РЕЖИМ (ГОЛОВА И ПЛЕЧИ)
      </button>
      {msg && <div className="mt-2 text-center text-amber-300/90 tracking-[0.08em]">{msg}</div>}
      <div className="mt-2 text-[9px] leading-relaxed tracking-[0.06em] text-sky-300/40">
        Голосом: «погуляй», «погуляй по всему экрану», «иди ко мне», «стой», «уменьшись», «стань больше», «свернись». Ctrl+колесо по Альфреду — размер.
      </div>
    </Panel>
  );
}
