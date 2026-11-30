"use client";

import { useState } from "react";
import { api, STATUS_LABEL, type Task } from "./api";

export default function TaskCard({ task, onChange }: { task: Task; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const st = STATUS_LABEL[task.status];

  async function act(action: "approve" | "reject") {
    setBusy(true);
    setErr("");
    const r = await api(`/api/tasks/${task.id}`, "POST", { action });
    if (r.error) setErr(r.error);
    setBusy(false);
    onChange();
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="flex items-start justify-between gap-3">
        <button onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left">
          <div className="truncate text-sm font-medium text-zinc-100">{task.title}</div>
          <div className="mt-0.5 text-xs text-zinc-500">
            #{task.id} · {task.kind} · {task.target === "device" ? "ноутбук" : "облако"} ·{" "}
            {new Date(task.createdAt).toLocaleTimeString()}
          </div>
        </button>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ring-1 ${st.cls}`}>{st.text}</span>
      </div>

      {task.status === "pending_approval" && (
        <div className="mt-3 flex gap-2">
          <button
            disabled={busy}
            onClick={() => act("approve")}
            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-medium text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            Разрешить
          </button>
          <button
            disabled={busy}
            onClick={() => act("reject")}
            className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
          >
            Отклонить
          </button>
        </div>
      )}
      {err && <p className="mt-2 text-xs text-rose-400">{err}</p>}

      {(open || task.status === "pending_approval") && (
        <pre className="mt-3 max-h-48 overflow-auto rounded-lg bg-black/40 p-2 text-xs text-zinc-300 whitespace-pre-wrap break-words">
          {JSON.stringify(task.payload, null, 2)}
        </pre>
      )}
      {task.result && (
        <pre
          className={`mt-2 overflow-auto rounded-lg bg-black/40 p-2 text-xs whitespace-pre-wrap break-words ${
            open ? "max-h-96" : "max-h-24"
          } ${task.status === "failed" ? "text-rose-300" : "text-zinc-300"}`}
        >
          {task.result}
        </pre>
      )}
      {task.hasImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/tasks/${task.id}/image`}
          alt="Снимок экрана"
          className="mt-2 max-h-64 rounded-lg border border-zinc-800"
          loading="lazy"
        />
      )}
    </div>
  );
}
