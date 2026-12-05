"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

type Memory = { id: number; fact: string; createdAt: string };

/** Всё, что Альфред запомнил о вас. Записи можно удалить — он их забудет. */
export default function MemoryPanel() {
  const [items, setItems] = useState<Memory[] | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ memories: Memory[] }>("/api/memories");
    if (r.memories) setItems(r.memories);
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function remove(id: number) {
    setItems((list) => list?.filter((m) => m.id !== id) ?? null);
    await api("/api/memories", "DELETE", { id });
  }

  return (
    <div className="h-full space-y-2 overflow-y-auto pr-1">
      <p className="text-xs text-zinc-500">
        Альфред сам записывает сюда устойчивые факты («запомни, что…»). Они подгружаются в каждый разговор.
      </p>
      {items === null && <p className="p-6 text-center text-sm text-zinc-500">Загрузка…</p>}
      {items?.length === 0 && <p className="p-6 text-center text-sm text-zinc-500">Пока ничего не запомнено. Скажите: «Запомни, что …».</p>}
      {items?.map((m) => (
        <div key={m.id} className="flex items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-sm">
          <span className="mt-0.5">🧠</span>
          <div className="min-w-0 flex-1 break-words text-zinc-200">{m.fact}</div>
          <button onClick={() => remove(m.id)} className="rounded-lg px-2 py-1 text-xs text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300">
            Забыть
          </button>
        </div>
      ))}
    </div>
  );
}
