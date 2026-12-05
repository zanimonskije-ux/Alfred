"use client";

import { useCallback, useEffect, useState } from "react";
import { api, isOnline, type Device, type Settings, type Task } from "./api";
import ChatPanel from "./ChatPanel";
import ConnectorsPanel from "./ConnectorsPanel";
import MemoryPanel from "./MemoryPanel";
import ScreenPanel from "./ScreenPanel";
import SettingsPanel from "./SettingsPanel";
import TaskCard from "./TaskCard";

type AuthState = { configured: boolean; authed: boolean } | null;

export default function App() {
  const [auth, setAuth] = useState<AuthState>(null);

  useEffect(() => {
    api<NonNullable<AuthState>>("/api/auth").then((r) => setAuth({ configured: !!r.configured, authed: !!r.authed }));
  }, []);

  if (!auth) return <div className="grid min-h-screen place-items-center text-zinc-500">Загрузка…</div>;
  if (!auth.authed) return <Login configured={auth.configured} onDone={() => setAuth({ configured: true, authed: true })} />;
  return <Dashboard onLogout={() => setAuth({ configured: true, authed: false })} />;
}

function Login({ configured, onDone }: { configured: boolean; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await api("/api/auth", "POST", { action: configured ? "login" : "setup", password });
    setBusy(false);
    if (r.error) setError(r.error);
    else onDone();
  }

  return (
    <main className="grid min-h-screen place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl border border-zinc-800 bg-zinc-900/70 p-8 shadow-2xl">
        <div className="text-center text-5xl">🎩</div>
        <h1 className="mt-3 text-center text-2xl font-semibold text-zinc-100">Альфред</h1>
        <p className="mt-1 text-center text-sm text-zinc-500">
          {configured ? "Введите пароль, чтобы войти" : "Первый запуск: придумайте пароль (от 8 символов). Он защищает доступ к вашему ноутбуку."}
        </p>
        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Пароль"
          className="mt-6 w-full rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-2.5 text-zinc-100 outline-none focus:border-indigo-500"
        />
        {error && <p className="mt-2 text-sm text-rose-400">{error}</p>}
        <button
          disabled={busy || !password}
          className="mt-4 w-full rounded-xl bg-indigo-500 py-2.5 font-medium text-white hover:bg-indigo-400 disabled:opacity-40"
        >
          {configured ? "Войти" : "Создать пароль и войти"}
        </button>
      </form>
    </main>
  );
}

const TABS = [
  { id: "chat", label: "Чат", icon: "💬" },
  { id: "screen", label: "Экран", icon: "🖥" },
  { id: "tasks", label: "Журнал", icon: "📋" },
  { id: "memory", label: "Память", icon: "🧠" },
  { id: "accounts", label: "Аккаунты", icon: "🔗" },
  { id: "settings", label: "Ноутбук", icon: "⚙️" },
] as const;

function Dashboard({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("chat");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [now, setNow] = useState(0);
  const [settings, setSettings] = useState<Settings>({ autonomy: "ask_risky", paused: false });

  const reloadTasks = useCallback(async () => {
    const r = await api<{ tasks: Task[] }>("/api/tasks");
    if (r.tasks) setTasks(r.tasks);
  }, []);

  const reload = useCallback(async () => {
    const [d, s] = await Promise.all([
      api<{ devices: Device[]; now: number }>("/api/devices"),
      api<Settings>("/api/settings"),
    ]);
    if (d.devices) {
      setDevices(d.devices);
      setNow(d.now);
    }
    if (s.autonomy) setSettings({ autonomy: s.autonomy, paused: s.paused });
  }, []);

  useEffect(() => {
    const first = setTimeout(() => {
      reload();
      reloadTasks();
    }, 0);
    const t = setInterval(() => {
      reload();
      reloadTasks();
    }, 2500);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [reload, reloadTasks]);

  async function togglePause() {
    const r = await api<Settings>("/api/settings", "PUT", { paused: !settings.paused });
    if (r.autonomy) setSettings({ autonomy: r.autonomy, paused: r.paused });
    reloadTasks();
  }

  const pending = tasks.filter((t) => t.status === "pending_approval").length;
  const online = isOnline(devices[0], now);

  return (
    <div className="mx-auto flex h-screen max-w-6xl flex-col px-3 py-3 sm:px-5">
      <header className="flex items-center gap-3 pb-3">
        <div className="text-2xl">🎩</div>
        <div>
          <h1 className="text-lg font-semibold leading-tight text-zinc-100">Альфред</h1>
          <p className="flex items-center gap-1.5 text-xs text-zinc-500">
            <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-emerald-400" : "bg-zinc-600"}`} />
            {devices[0] ? `${devices[0].name}: ${online ? "онлайн" : "оффлайн"}` : "ноутбук не подключён"}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={togglePause}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              settings.paused ? "bg-emerald-500 text-emerald-950 hover:bg-emerald-400" : "bg-rose-600 text-white hover:bg-rose-500"
            }`}
            title="Аварийная остановка: отменяет все задачи и блокирует выполнение"
          >
            {settings.paused ? "▶ Снять паузу" : "⏹ СТОП"}
          </button>
          <button
            onClick={async () => {
              await api("/api/auth", "POST", { action: "logout" });
              onLogout();
            }}
            className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700"
          >
            Выйти
          </button>
        </div>
      </header>

      {settings.paused && (
        <div className="mb-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-2 text-center text-sm text-rose-200">
          Аварийная остановка активна — Альфред ничего не выполняет.
        </div>
      )}

      <nav className="flex gap-1 overflow-x-auto border-b border-zinc-800 pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`relative whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${
              tab === t.id ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t.icon} {t.label}
            {t.id === "chat" && pending > 0 && (
              <span className="ml-1.5 rounded-full bg-amber-400 px-1.5 text-xs font-semibold text-amber-950">{pending}</span>
            )}
          </button>
        ))}
      </nav>

      <main className="min-h-0 flex-1 pt-3">
        {tab === "chat" && <ChatPanel tasks={tasks} reloadTasks={reloadTasks} />}
        {tab === "screen" && <ScreenPanel devices={devices} now={now} reload={reload} reloadTasks={reloadTasks} />}
        {tab === "tasks" && (
          <div className="h-full space-y-2 overflow-y-auto pr-1">
            {tasks.length === 0 && <p className="p-6 text-center text-sm text-zinc-500">Пока ни одного действия.</p>}
            {tasks.map((t) => (
              <TaskCard key={`${t.id}-${t.status}`} task={t} onChange={reloadTasks} />
            ))}
          </div>
        )}
        {tab === "memory" && <MemoryPanel />}
        {tab === "accounts" && <ConnectorsPanel />}
        {tab === "settings" && <SettingsPanel devices={devices} settings={settings} now={now} reload={reload} />}
      </main>
    </div>
  );
}
