export type Task = {
  id: number;
  target: string;
  kind: string;
  title: string;
  payload: Record<string, unknown>;
  status: "pending_approval" | "queued" | "running" | "done" | "failed" | "rejected";
  risky: boolean;
  result: string | null;
  hasImage: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Device = {
  id: number;
  name: string;
  platform: string | null;
  hostname: string | null;
  watch: boolean;
  lastSeen: string | null;
  lastScreenAt: string | null;
};

export type ConnectorInfo = {
  provider: string;
  label: string;
  hint: string;
  fields: { key: string; label: string; secret?: boolean; placeholder?: string }[];
  config: Record<string, string>;
  connected: boolean;
  enabled: boolean;
};

export type Settings = { autonomy: "ask_all" | "ask_risky" | "auto"; paused: boolean };

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T & { error?: string }> {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth")) window.location.reload();
  return data as T & { error?: string };
}

export function isOnline(d: Device | undefined, now: number) {
  return !!d?.lastSeen && now - new Date(d.lastSeen).getTime() < 15_000;
}

export const STATUS_LABEL: Record<Task["status"], { text: string; cls: string }> = {
  pending_approval: { text: "ждёт подтверждения", cls: "bg-amber-500/15 text-amber-300 ring-amber-500/30" },
  queued: { text: "в очереди", cls: "bg-sky-500/15 text-sky-300 ring-sky-500/30" },
  running: { text: "выполняется", cls: "bg-violet-500/15 text-violet-300 ring-violet-500/30" },
  done: { text: "готово", cls: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" },
  failed: { text: "ошибка", cls: "bg-rose-500/15 text-rose-300 ring-rose-500/30" },
  rejected: { text: "отклонено", cls: "bg-zinc-500/15 text-zinc-400 ring-zinc-500/30" },
};
