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
      <TelegramStatus connected={list.find((c) => c.provider === "telegram")?.connected ?? false} />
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

type TgStatus = { configured: boolean; online: boolean; bot: string | null; chatId: string; error: string | null };

/** Показывает, виден ли Telegram (т.е. включён ли VPN), и умеет отправить тестовое сообщение. */
function TelegramStatus({ connected }: { connected: boolean }) {
  const [st, setSt] = useState<TgStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const check = useCallback(async () => {
    setBusy(true);
    const r = await api<TgStatus>("/api/telegram");
    setSt(r as TgStatus);
    setBusy(false);
  }, []);

  useEffect(() => {
    if (!connected) return;
    const t = setTimeout(check, 0);
    const iv = setInterval(check, 30_000);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, [connected, check]);

  async function test() {
    setBusy(true);
    setNote("");
    const r = await api<{ ok?: boolean; result?: string }>("/api/telegram", "POST", {});
    setNote(r.ok ? "Сообщение отправлено — проверьте Telegram" : (r.error ?? "Не удалось отправить"));
    setBusy(false);
    check();
  }

  return (
    <div className="rounded-2xl border border-sky-900/60 bg-sky-950/20 p-4 md:col-span-2">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-medium text-zinc-100">Связь с Telegram{st?.bot ? ` · @${st.bot}` : ""}</h3>
        <span
          className={`rounded-full px-2 py-0.5 text-xs ring-1 ${
            st?.online
              ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
              : "bg-amber-500/15 text-amber-300 ring-amber-500/30"
          }`}
        >
          {!connected ? "бот не настроен" : st === null ? "проверяю…" : st.online ? "VPN включён — Telegram доступен" : "Telegram недоступен — включите VPN"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={check}
            disabled={busy || !connected}
            className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-700 disabled:opacity-50"
          >
            Проверить
          </button>
          <button
            onClick={test}
            disabled={busy || !connected}
            className="rounded-lg bg-sky-500 px-3 py-1.5 text-sm text-white hover:bg-sky-400 disabled:opacity-50"
          >
            Отправить тест
          </button>
        </div>
      </div>
      <p className="mt-2 text-xs text-zinc-500">
        Telegram в России работает только с VPN. Пока VPN выключен, сообщения Альфреда ждут в очереди и уходят сами, как
        только VPN включится. {note && <span className="text-zinc-300">{note}</span>}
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
