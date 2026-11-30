"use client";

import { useEffect, useState } from "react";
import { api, isOnline, type Device } from "./api";

export default function ScreenPanel({
  devices,
  now,
  reload,
  reloadTasks,
}: {
  devices: Device[];
  now: number;
  reload: () => void;
  reloadTasks: () => void;
}) {
  const device = devices[0];
  const online = isOnline(device, now);
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    const t = setInterval(() => setTick((v) => v + 1), 2000);
    return () => clearInterval(t);
  }, []);

  if (!device) {
    return (
      <Empty>
        Ноутбук ещё не подключён. Откройте раздел <b>«Ноутбук»</b>, создайте устройство и запустите агента.
      </Empty>
    );
  }

  async function toggleWatch() {
    await api(`/api/devices/${device.id}`, "PATCH", { watch: !device.watch });
    reload();
  }

  async function snap() {
    const r = await api("/api/tasks", "POST", { kind: "screenshot", title: "Снимок экрана", payload: {} });
    setMsg(r.error ?? "Снимок запрошен — появится через пару секунд");
    reloadTasks();
  }

  const age = device.lastScreenAt ? Math.round((now - new Date(device.lastScreenAt).getTime()) / 1000) : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 text-sm ${online ? "text-emerald-300" : "text-zinc-500"}`}>
          <span className={`h-2 w-2 rounded-full ${online ? "bg-emerald-400" : "bg-zinc-600"}`} />
          {device.name} — {online ? "онлайн" : "оффлайн"}
        </span>
        <div className="ml-auto flex gap-2">
          <button
            onClick={toggleWatch}
            className={`rounded-lg px-3 py-1.5 text-sm ${
              device.watch ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40" : "bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
            }`}
          >
            {device.watch ? "● Слежу за экраном — выключить" : "Включить слежение"}
          </button>
          <button onClick={snap} className="rounded-lg bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-400">
            Снимок сейчас
          </button>
        </div>
      </div>
      {msg && <p className="text-xs text-zinc-400">{msg}</p>}

      <div className="grid min-h-0 flex-1 place-items-center overflow-hidden rounded-xl border border-zinc-800 bg-black/50">
        {device.lastScreenAt ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/devices/${device.id}/screen?t=${device.lastScreenAt}&k=${tick}`}
            alt="Экран ноутбука"
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <p className="p-6 text-center text-sm text-zinc-500">Кадров пока нет. Включите слежение или сделайте снимок.</p>
        )}
      </div>
      <p className="text-xs text-zinc-500">
        {age !== null ? `Последний кадр: ${age} с назад. ` : ""}
        При включённом слежении агент отправляет кадр каждые ~3 секунды, и Альфред видит его при ответах в чате.
      </p>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="grid h-full place-items-center p-6 text-center text-sm text-zinc-500">{children}</div>;
}
