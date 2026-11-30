"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type ConnectorInfo } from "./api";

export default function ConnectorsPanel() {
  const [list, setList] = useState<ConnectorInfo[]>([]);

  const load = useCallback(async () => {
    const r = await api<{ connectors: ConnectorInfo[] }>("/api/connectors");
    if (r.connectors) setList(r.connectors);
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="grid gap-4 overflow-y-auto pr-1 md:grid-cols-2">
      {list.map((c) => (
        <Card key={c.provider} info={c} onSaved={load} />
      ))}
      <p className="text-xs text-zinc-500 md:col-span-2">
        Вход осуществляется через официальные API по вашим токенам — пароли от аккаунтов Альфреду не нужны. Токены хранятся
        в вашей базе данных и никогда не отправляются обратно в браузер.
      </p>
    </div>
  );
}

function Card({ info, onSaved }: { info: ConnectorInfo; onSaved: () => void }) {
  const [form, setForm] = useState<Record<string, string>>(info.config);
  const [note, setNote] = useState("");

  async function save() {
    const r = await api("/api/connectors", "PUT", { provider: info.provider, config: form, enabled: true });
    setNote(r.error ?? "Сохранено");
    onSaved();
  }

  async function remove() {
    await api(`/api/connectors?provider=${info.provider}`, "DELETE");
    setForm(Object.fromEntries(info.fields.map((f) => [f.key, ""])));
    setNote("Отключено");
    onSaved();
  }

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-medium text-zinc-100">{info.label}</h3>
        <span
          className={`rounded-full px-2 py-0.5 text-xs ring-1 ${
            info.connected
              ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
              : "bg-zinc-500/15 text-zinc-400 ring-zinc-500/30"
          }`}
        >
          {info.connected ? "подключено" : "не подключено"}
        </span>
      </div>
      <p className="mt-1 text-xs text-zinc-500">{info.hint}</p>
      <div className="mt-3 space-y-2">
        {info.fields.map((f) => (
          <label key={f.key} className="block">
            <span className="text-xs text-zinc-400">{f.label}</span>
            <input
              type={f.secret ? "password" : "text"}
              value={form[f.key] ?? ""}
              placeholder={f.placeholder}
              autoComplete="off"
              onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
              className="mt-0.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
            />
          </label>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button onClick={save} className="rounded-lg bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-400">
          Сохранить
        </button>
        {info.connected && (
          <button onClick={remove} className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700">
            Отключить
          </button>
        )}
        {note && <span className="text-xs text-zinc-400">{note}</span>}
      </div>
    </div>
  );
}
