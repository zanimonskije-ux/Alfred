"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Task } from "./api";
import TaskCard from "./TaskCard";

type Msg = { id: number; role: "user" | "assistant"; content: string };

export default function ChatPanel({ tasks, reloadTasks }: { tasks: Task[]; reloadTasks: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [llm, setLlm] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await api<{ messages: Msg[]; llm: boolean }>("/api/chat");
    if (r.messages) {
      setMsgs(r.messages);
      setLlm(r.llm);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 3000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.length]);

  async function send() {
    const value = text.trim();
    if (!value || sending) return;
    setText("");
    setSending(true);
    setMsgs((m) => [...m, { id: -Date.now(), role: "user", content: value }]);
    await api("/api/chat", "POST", { text: value });
    setSending(false);
    load();
    reloadTasks();
  }

  const pending = tasks.filter((t) => t.status === "pending_approval");

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!llm && (
        <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          LLM не подключён — Альфред понимает только команды вида <code>/sh</code>, <code>/screen</code>,{" "}
          <code>/tg</code>, <code>/vk</code>, <code>/mail</code>, <code>/ig</code>. Добавьте переменную окружения{" "}
          <code>LLM_API_KEY</code> (и при желании <code>LLM_BASE_URL</code>, <code>LLM_MODEL</code>), чтобы он понимал
          обычную речь.
        </div>
      )}

      {pending.length > 0 && (
        <div className="mb-3 space-y-2">
          <div className="text-xs font-medium uppercase tracking-wide text-amber-300">
            Ждут вашего решения: {pending.length}
          </div>
          {pending.map((t) => (
            <TaskCard key={t.id} task={t} onChange={reloadTasks} />
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {msgs.length === 0 && (
          <div className="grid h-full place-items-center text-center text-sm text-zinc-500">
            <div>
              <div className="mb-2 text-4xl">🎩</div>
              Добрый день. Чем могу помочь?
              <div className="mt-1 text-xs">Например: «Сделай скриншот» или «Что у меня сейчас на экране?»</div>
            </div>
          </div>
        )}
        {msgs.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm ${
                m.role === "user" ? "bg-indigo-500 text-white" : "bg-zinc-800 text-zinc-100"
              }`}
            >
              {m.content}
            </div>
          </div>
        ))}
        {sending && <div className="text-xs text-zinc-500">Альфред думает…</div>}
        <div ref={bottom} />
      </div>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
          placeholder="Напишите Альфреду…"
          className="flex-1 resize-none rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500"
        />
        <button
          disabled={sending || !text.trim()}
          className="rounded-xl bg-indigo-500 px-5 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-40"
        >
          Отправить
        </button>
      </form>
    </div>
  );
}
