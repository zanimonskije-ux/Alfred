"use client";

import { useState } from "react";
import { api, isOnline, type Device, type Settings } from "./api";

const MODES: { id: Settings["autonomy"]; title: string; text: string }[] = [
  { id: "ask_all", title: "Спрашивать всё", text: "Любое действие, даже снимок экрана, ждёт вашего «Разрешить»." },
  {
    id: "ask_risky",
    title: "Спрашивать об опасном",
    text: "Команды, ввод текста, запись файлов, посты и письма — только после подтверждения. Снимки и чтение — сразу.",
  },
  { id: "auto", title: "Полная автономия", text: "Альфред делает всё сам без вопросов. Используйте осознанно." },
];

export default function SettingsPanel({
  devices,
  settings,
  now,
  reload,
}: {
  devices: Device[];
  settings: Settings;
  now: number;
  reload: () => void;
}) {
  const [name, setName] = useState("Мой ноутбук");
  const [pair, setPair] = useState<{ token: string } | null>(null);
  const [pw, setPw] = useState({ current: "", next: "" });
  const [pwNote, setPwNote] = useState("");
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  async function create() {
    const r = await api<{ token: string }>("/api/devices", "POST", { name });
    if (r.token) setPair({ token: r.token });
    reload();
  }

  async function changePw() {
    const r = await api("/api/auth", "POST", { action: "change", password: pw.current, newPassword: pw.next });
    setPwNote(r.error ?? "Пароль изменён");
    if (!r.error) setPw({ current: "", next: "" });
  }

  const cmd = pair
    ? `curl -O ${origin}/alfred-agent.mjs\nnode alfred-agent.mjs --url ${origin} --token ${pair.token}`
    : "";

  return (
    <div className="space-y-5 overflow-y-auto pr-1">
      <Section title="Уровень доверия">
        <div className="grid gap-2 md:grid-cols-3">
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={async () => {
                await api("/api/settings", "PUT", { autonomy: m.id });
                reload();
              }}
              className={`rounded-xl border p-3 text-left ${
                settings.autonomy === m.id ? "border-indigo-500 bg-indigo-500/10" : "border-zinc-800 hover:border-zinc-700"
              }`}
            >
              <div className="text-sm font-medium text-zinc-100">{m.title}</div>
              <div className="mt-1 text-xs text-zinc-500">{m.text}</div>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Ноутбук">
        <p className="text-xs text-zinc-500">
          Альфред управляет ноутбуком через небольшого агента, который запускается у вас на компьютере (нужен Node.js 18+).
          Сайт напрямую зайти в ваш ноутбук не может — это сделано намеренно: агент исходящий, ничего открывать в
          роутере не нужно, а остановить его можно закрыв терминал.
        </p>

        <div className="mt-3 space-y-2">
          {devices.map((d) => (
            <div key={d.id} className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
              <span className={`h-2 w-2 rounded-full ${isOnline(d, now) ? "bg-emerald-400" : "bg-zinc-600"}`} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-zinc-100">{d.name}</div>
                <div className="text-xs text-zinc-500">
                  {d.hostname ?? "ещё не подключался"} {d.platform ? `· ${d.platform}` : ""}
                </div>
              </div>
              <button
                onClick={async () => {
                  if (!confirm(`Отозвать доступ устройства «${d.name}»?`)) return;
                  await api(`/api/devices/${d.id}`, "DELETE");
                  reload();
                }}
                className="rounded-lg bg-zinc-800 px-3 py-1 text-xs text-rose-300 hover:bg-zinc-700"
              >
                Отозвать
              </button>
            </div>
          ))}
        </div>

        <div className="mt-3 flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm outline-none focus:border-indigo-500"
          />
          <button onClick={create} className="rounded-lg bg-indigo-500 px-4 py-1.5 text-sm text-white hover:bg-indigo-400">
            Подключить ноутбук
          </button>
        </div>

        {pair && (
          <div className="mt-3 rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-3">
            <p className="text-xs text-indigo-200">
              Токен показывается один раз. Выполните на ноутбуке в терминале (флаг <code>--confirm</code> добавит
              локальное подтверждение опасных действий):
            </p>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-black/50 p-2 text-xs whitespace-pre-wrap break-all text-zinc-200">
              {cmd}
            </pre>
            <button
              onClick={() => navigator.clipboard?.writeText(cmd)}
              className="mt-2 rounded-lg bg-zinc-800 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
            >
              Скопировать
            </button>
          </div>
        )}
      </Section>

      <Section title="Пароль панели">
        <div className="flex flex-wrap gap-2">
          <input
            type="password"
            placeholder="Текущий"
            value={pw.current}
            onChange={(e) => setPw({ ...pw, current: e.target.value })}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm outline-none focus:border-indigo-500"
          />
          <input
            type="password"
            placeholder="Новый (от 8 символов)"
            value={pw.next}
            onChange={(e) => setPw({ ...pw, next: e.target.value })}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm outline-none focus:border-indigo-500"
          />
          <button onClick={changePw} className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700">
            Сменить
          </button>
          {pwNote && <span className="self-center text-xs text-zinc-400">{pwNote}</span>}
        </div>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
      <h3 className="mb-3 text-sm font-semibold text-zinc-200">{title}</h3>
      {children}
    </section>
  );
}
