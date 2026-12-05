"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { api, type Task } from "./api";
import TaskCard from "./TaskCard";
import type { AlfredStatus } from "@/avatar/states";
import { STATE_META } from "@/avatar/states";

const AvatarStage = dynamic(() => import("@/avatar/AvatarStage"), {
  ssr: false,
  loading: () => <div className="grid h-full place-items-center text-sm text-zinc-500">Альфред одевается…</div>,
});

type Msg = { id: number; role: "user" | "assistant"; content: string };
type Step = { id: string; name: string; title: string; state: "running" | "done" | "failed" | "pending"; result?: string };
type Ev =
  | { type: "token"; text: string }
  | { type: "phase"; phase: "thinking" | "tool" | "speaking" }
  | ({ type: "tool" } & Step)
  | { type: "error"; message: string }
  | { type: "done" };

const STEP_ICON: Record<Step["state"], string> = { running: "⏳", done: "✓", failed: "✗", pending: "⏸" };
const STEP_CLS: Record<Step["state"], string> = {
  running: "border-violet-500/30 bg-violet-500/10 text-violet-200",
  done: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
  failed: "border-rose-500/30 bg-rose-500/10 text-rose-200",
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-200",
};

/** Лёгкая разметка: ```блоки кода``` и `встроенный код`. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/```(?:\w+)?\n?([\s\S]*?)```/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="my-2 overflow-x-auto rounded-lg bg-black/40 p-2.5 text-xs text-zinc-200">
            {p.trim()}
          </pre>
        ) : (
          <span key={i}>
            {p.split(/`([^`\n]+)`/g).map((q, j) =>
              j % 2 === 1 ? (
                <code key={j} className="rounded bg-black/30 px-1 py-0.5 text-[0.85em] text-indigo-200">
                  {q}
                </code>
              ) : (
                <span key={j}>{q.replace(/\*\*(.+?)\*\*/g, "$1")}</span>
              ),
            )}
          </span>
        ),
      )}
    </>
  );
}

export default function ChatPanel({ tasks, reloadTasks }: { tasks: Task[]; reloadTasks: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [llm, setLlm] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [live, setLive] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [phase, setPhase] = useState<"idle" | "thinking" | "tool" | "speaking">("idle");
  const [typing, setTyping] = useState(false);
  const [failed, setFailed] = useState(false);
  const [voice, setVoice] = useState(false);
  const [talking, setTalking] = useState(false);
  const [showAvatar, setShowAvatar] = useState(true);
  const [bust, setBust] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const level = useRef(0);
  const sendingRef = useRef(false);

  const load = useCallback(async () => {
    if (sendingRef.current) return;
    const r = await api<{ messages: Msg[]; llm: boolean }>("/api/chat");
    if (r.messages && !sendingRef.current) {
      setMsgs(r.messages);
      setLlm(r.llm);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 4000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  useEffect(() => {
    const v = localStorage.getItem("alfred_voice") === "1";
    const t = setTimeout(() => setVoice(v), 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs.length, live, steps.length]);

  // озвучка ответа голосом браузера: рот двигается в такт, пока Альфред говорит
  const speak = useCallback((reply: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !reply.trim()) return;
    window.speechSynthesis.cancel();
    const clean = reply.replace(/```[\s\S]*?```/g, " код опущен ").replace(/[`*#_>]/g, "").slice(0, 1500);
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = "ru-RU";
    u.rate = 1.04;
    const ru = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("ru") && /male|муж|pavel|dmitri|yuri|microsoft/i.test(v.name)) ??
      window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("ru"));
    if (ru) u.voice = ru;
    u.onstart = () => setTalking(true);
    u.onboundary = () => (level.current = Math.min(1, 0.6 + Math.random() * 0.4));
    u.onend = u.onerror = () => setTalking(false);
    window.speechSynthesis.speak(u);
  }, []);

  useEffect(() => {
    if (!talking) return;
    const id = setInterval(() => (level.current = Math.max(level.current, 0.35 + Math.random() * 0.4)), 120);
    return () => clearInterval(id);
  }, [talking]);

  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  async function send() {
    const value = text.trim();
    if (!value || sendingRef.current) return;
    sendingRef.current = true;
    window.speechSynthesis?.cancel();
    setTalking(false);
    setText("");
    setSending(true);
    setFailed(false);
    setLive("");
    setSteps([]);
    setPhase("thinking");
    setMsgs((m) => [...m, { id: -Date.now(), role: "user", content: value }]);

    let acc = "";
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: value }),
      });
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        buf += dec.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Ev;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (ev.type === "token") {
            acc += ev.text;
            level.current = Math.min(1, level.current + 0.45);
            setLive(acc);
          } else if (ev.type === "phase") {
            setPhase(ev.phase);
          } else if (ev.type === "tool") {
            setSteps((s) => {
              const i = s.findIndex((x) => x.id === ev.id);
              const step: Step = { id: ev.id, name: ev.name, title: ev.title, state: ev.state, result: ev.result };
              if (i < 0) return [...s, step];
              const c = s.slice();
              c[i] = step;
              return c;
            });
            if (ev.state !== "running") reloadTasks();
          } else if (ev.type === "error") {
            setFailed(true);
          }
        }
      }
    } catch (e) {
      setFailed(true);
      acc ||= `Не удалось получить ответ: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      sendingRef.current = false;
      setSending(false);
      setPhase("idle");
      setLive("");
      setSteps([]);
      await load();
      reloadTasks();
      if (voice && acc) speak(acc);
    }
  }

  const pending = tasks.filter((t) => t.status === "pending_approval");
  const status: AlfredStatus = failed
    ? "error"
    : talking || phase === "speaking"
      ? "speaking"
      : phase === "thinking" || phase === "tool"
        ? "thinking"
        : typing && text.trim()
          ? "listening"
          : "idle";

  return (
    <div className="flex h-full min-h-0 gap-4">
      {showAvatar && (
        <aside className="relative hidden w-[320px] shrink-0 overflow-hidden rounded-3xl border border-zinc-800 bg-[radial-gradient(ellipse_at_50%_30%,#1c2433_0%,#0b0e14_75%)] lg:block xl:w-[380px]">
          <AvatarStage status={status} levelRef={level} mode={bust ? "bust" : "full"} />
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-3">
            <span className="rounded-full bg-black/40 px-2.5 py-1 text-[11px] font-medium tracking-wide backdrop-blur" style={{ color: STATE_META[status].hex }}>
              ● {STATE_META[status].label}
            </span>
            <div className="pointer-events-auto flex gap-1">
              <button onClick={() => setBust((b) => !b)} className="rounded-full bg-black/40 px-2.5 py-1 text-[11px] text-zinc-300 backdrop-blur hover:bg-black/60" title="Крупный план">
                {bust ? "Рост" : "Крупно"}
              </button>
              <button
                onClick={() => {
                  const v = !voice;
                  setVoice(v);
                  localStorage.setItem("alfred_voice", v ? "1" : "0");
                  if (!v) {
                    window.speechSynthesis?.cancel();
                    setTalking(false);
                  }
                }}
                className={`rounded-full px-2.5 py-1 text-[11px] backdrop-blur ${voice ? "bg-indigo-500/80 text-white" : "bg-black/40 text-zinc-300 hover:bg-black/60"}`}
                title="Озвучивать ответы голосом"
              >
                {voice ? "🔊 Голос" : "🔈 Голос"}
              </button>
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-2 text-center text-[10px] text-zinc-500">Двойной клик — поклон</div>
        </aside>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!llm && (
          <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            LLM не подключён — Альфред понимает только команды вида <code>/sh</code>, <code>/screen</code>, <code>/tg</code>, <code>/vk</code>, <code>/mail</code>,{" "}
            <code>/ig</code>. Добавьте переменную окружения <code>LLM_API_KEY</code> (и при желании <code>LLM_BASE_URL</code>, <code>LLM_MODEL</code>), чтобы он
            понимал обычную речь и сам решал сложные задачи.
          </div>
        )}

        {pending.length > 0 && (
          <div className="mb-3 space-y-2">
            <div className="text-xs font-medium uppercase tracking-wide text-amber-300">Ждут вашего решения: {pending.length}</div>
            {pending.map((t) => (
              <TaskCard key={t.id} task={t} onChange={reloadTasks} />
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {msgs.length === 0 && !sending && (
            <div className="grid h-full place-items-center text-center text-sm text-zinc-500">
              <div>
                <div className="mb-2 text-4xl">🎩</div>
                Добрый день. Чем могу помочь?
                <div className="mt-1 text-xs">Например: «Сделай скриншот», «Найди свежие новости про SpaceX» или «Запомни, что я пью кофе без сахара»</div>
              </div>
            </div>
          )}
          {msgs.map((m) => (
            <Bubble key={m.id} role={m.role}>
              <RichText text={m.content} />
            </Bubble>
          ))}
          {sending && steps.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {steps.map((s) => (
                <span key={s.id} title={s.result} className={`max-w-full truncate rounded-full border px-2.5 py-1 text-xs ${STEP_CLS[s.state]}`}>
                  {STEP_ICON[s.state]} {s.title}
                </span>
              ))}
            </div>
          )}
          {sending && live && (
            <Bubble role="assistant">
              <RichText text={live} />
              <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-indigo-300" />
            </Bubble>
          )}
          {sending && !live && (
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <span className="flex gap-1">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-500" style={{ animationDelay: `${i * 120}ms` }} />
                ))}
              </span>
              {phase === "tool" ? "Альфред работает…" : "Альфред думает…"}
            </div>
          )}
          <div ref={bottom} />
        </div>

        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <button
            type="button"
            onClick={() => setShowAvatar((v) => !v)}
            className="hidden rounded-xl bg-zinc-900 px-3 text-sm text-zinc-400 hover:text-zinc-200 lg:block"
            title="Показать/скрыть Альфреда"
          >
            🎩
          </button>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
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
            className="rounded-xl bg-indigo-500 px-5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
          >
            Отправить
          </button>
        </form>
      </div>
    </div>
  );
}

function Bubble({ role, children }: { role: "user" | "assistant"; children: React.ReactNode }) {
  return (
    <div className={`flex ${role === "user" ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2 text-sm leading-relaxed ${
          role === "user" ? "bg-indigo-500 text-white" : "bg-zinc-800 text-zinc-100"
        }`}
      >
        {children}
      </div>
    </div>
  );
}
