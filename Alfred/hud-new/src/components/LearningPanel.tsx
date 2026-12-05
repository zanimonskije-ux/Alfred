import { useCallback, useEffect, useState } from "react";
import { Brain, Globe2, RefreshCw } from "lucide-react";
import { Panel } from "./Hud";

interface LearningStatus {
  enabled: boolean;
  config?: { auto_skills: boolean; world: boolean };
  interactions?: number;
  good?: number;
  bad?: number;
  lessons?: string[];
  macros?: string[];
  skills?: string[];
  topics?: string[];
  changes?: { ts: number; kind: string; text: string }[];
  tuning?: { history: number; max_tokens: number; max_steps: number };
  world?: { ts: number; summary: string; hot: string[]; headlines: string[] };
}

const ago = (ts: number) => {
  if (!ts) return "ещё не обновлялся";
  const m = Math.floor((Date.now() / 1000 - ts) / 60);
  return m < 2 ? "только что" : m < 90 ? `${m} мин назад` : `${Math.floor(m / 60)} ч назад`;
};

/** Что Альфред узнал и чему научился, пока работает: мир, уроки, навыки, макросы. */
export default function LearningPanel() {
  const [s, setS] = useState<LearningStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setS((await (await fetch("/api/learning/status")).json()) as LearningStatus);
    } catch {
      setS(null);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(load, 10000);
    return () => window.clearInterval(id);
  }, [load]);

  const post = async (path: string, body?: object) => {
    setBusy(true);
    try {
      await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
    } catch {
      /* alfred.py не запущен */
    }
    await load();
    setBusy(false);
  };

  if (!s) return <Panel className="w-[300px] p-3 text-[10px] tracking-[0.18em] text-sky-300/60">САМООБУЧЕНИЕ · нет связи с alfred.py</Panel>;
  const w = s.world;

  return (
    <Panel className="max-h-[70vh] w-[300px] overflow-y-auto p-3 text-[10px] tracking-[0.12em]">
      <div className="mb-2 flex items-center justify-between text-sky-300/60">
        <span className="flex items-center gap-1.5">
          <Brain size={12} /> САМООБУЧЕНИЕ
        </span>
        <button className={`chip ${s.enabled ? "!text-emerald-300" : "!text-amber-300"}`} onClick={() => post("/api/learning/config", { enabled: !s.enabled })}>
          {s.enabled ? "● ВКЛ" : "○ ВЫКЛ"}
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1.5 text-center">
        {[
          ["ДИАЛОГОВ", s.interactions ?? 0],
          ["УРОКОВ", s.lessons?.length ?? 0],
          ["НАВЫКОВ", s.skills?.length ?? 0],
        ].map(([k, v]) => (
          <div key={String(k)} className="rounded border border-white/10 bg-white/5 py-1.5">
            <div className="text-base tracking-normal text-white">{v}</div>
            <div className="text-[8px] text-sky-300/50">{k}</div>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between text-sky-300/60">
        <span className="flex items-center gap-1.5">
          <Globe2 size={12} /> МИР · {ago(w?.ts ?? 0)}
        </span>
        <button className="chip" disabled={busy} onClick={() => post("/api/learning/refresh")}>
          <RefreshCw size={10} className={busy ? "animate-spin" : ""} />
        </button>
      </div>
      {w?.summary && <p className="mt-1.5 text-[10.5px] normal-case leading-snug tracking-normal text-sky-100/85">{w.summary}</p>}
      {w?.hot && w.hot.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {w.hot.slice(0, 8).map((h) => (
            <span key={h} className="chip normal-case tracking-normal">
              {h}
            </span>
          ))}
        </div>
      )}
      <ul className="mt-1.5 space-y-1 normal-case tracking-normal text-sky-100/70">
        {(w?.headlines ?? []).slice(0, 4).map((h) => (
          <li key={h} className="line-clamp-2 text-[10px] leading-snug">
            · {h}
          </li>
        ))}
      </ul>

      {(s.lessons?.length ?? 0) > 0 && (
        <>
          <div className="mt-3 text-sky-300/60">УРОКИ</div>
          <ul className="mt-1 space-y-1 normal-case tracking-normal text-sky-100/80">
            {s.lessons!.slice(0, 3).map((l) => (
              <li key={l} className="text-[10px] leading-snug">
                ✦ {l}
              </li>
            ))}
          </ul>
        </>
      )}
      {(s.macros?.length ?? 0) > 0 && (
        <div className="mt-3 normal-case tracking-normal text-sky-100/70">
          <span className="tracking-[0.12em] text-sky-300/60">МГНОВЕННО БЕЗ МОДЕЛИ: </span>
          {s.macros!.join(" · ")}
        </div>
      )}
      {(s.changes?.length ?? 0) > 0 && (
        <>
          <div className="mt-3 text-sky-300/60">ЖУРНАЛ УЛУЧШЕНИЙ</div>
          <ul className="mt-1 space-y-1 normal-case tracking-normal text-sky-100/70">
            {s.changes!.slice(0, 4).map((c) => (
              <li key={c.ts + c.text} className="text-[10px] leading-snug">
                <span className="text-cyan-300/80">[{c.kind}]</span> {c.text}
              </li>
            ))}
          </ul>
        </>
      )}
      {s.tuning && (
        <div className="mt-3 text-[9px] tracking-[0.08em] text-sky-300/40">
          АВТОНАСТРОЙКА: история {s.tuning.history} · ответ ≤{s.tuning.max_tokens} ток. · шагов {s.tuning.max_steps}
        </div>
      )}
      <div className="mt-2 text-[9px] normal-case leading-snug tracking-normal text-sky-300/40">
        Голосом: «что в мире?», «чему ты научился?», «отмени последнее улучшение», «выключи самообучение».
      </div>
    </Panel>
  );
}
