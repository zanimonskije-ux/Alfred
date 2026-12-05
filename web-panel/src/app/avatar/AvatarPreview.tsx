"use client";

import { useEffect, useRef, useState } from "react";
import AvatarStage, { type AvatarMode } from "@/avatar/AvatarStage";
import type { AlfredStatus } from "@/avatar/states";

const STATUSES: { id: AlfredStatus; label: string }[] = [
  { id: "idle", label: "Готов" },
  { id: "listening", label: "Слушает" },
  { id: "thinking", label: "Думает" },
  { id: "speaking", label: "Говорит" },
  { id: "error", label: "Ошибка" },
];

/** Отдельная страница с Альфредом: можно вывести на второй экран или в OBS. ?state=speaking&mode=bust */
export default function AvatarPreview() {
  const [status, setStatus] = useState<AlfredStatus>("idle");
  const [mode, setMode] = useState<AvatarMode>("full");
  const level = useRef(0);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = q.get("state") as AlfredStatus | null;
    const timer = setTimeout(() => {
      if (s && STATUSES.some((x) => x.id === s)) setStatus(s);
      if (q.get("mode") === "bust") setMode("bust");
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // в демо-режиме «говорит» имитируем речь
  useEffect(() => {
    if (status !== "speaking") return;
    const id = setInterval(() => (level.current = Math.max(level.current, 0.4 + Math.random() * 0.6)), 110);
    return () => clearInterval(id);
  }, [status]);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[radial-gradient(ellipse_at_50%_35%,#1c2433_0%,#0b0e14_70%)]">
      <AvatarStage status={status} levelRef={level} mode={mode} />
      <div className="absolute left-1/2 top-4 flex -translate-x-1/2 flex-wrap justify-center gap-1.5 rounded-2xl bg-black/40 p-1.5 backdrop-blur">
        {STATUSES.map((s) => (
          <button
            key={s.id}
            onClick={() => setStatus(s.id)}
            className={`rounded-xl px-3 py-1.5 text-sm transition ${status === s.id ? "bg-indigo-500 text-white" : "text-zinc-300 hover:bg-white/10"}`}
          >
            {s.label}
          </button>
        ))}
        <button onClick={() => setMode(mode === "full" ? "bust" : "full")} className="rounded-xl px-3 py-1.5 text-sm text-zinc-300 hover:bg-white/10">
          {mode === "full" ? "Крупно" : "В полный рост"}
        </button>
      </div>
      <p className="pointer-events-none absolute bottom-3 w-full text-center text-xs text-zinc-500">Двойной клик — поклон · взгляд следует за курсором</p>
    </div>
  );
}
