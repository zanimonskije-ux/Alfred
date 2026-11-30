import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, tasks } from "@/db/schema";
import { getSettings } from "@/lib/auth";
import { runConnectorAction } from "@/lib/connectors";

export const DEVICE_KINDS = ["shell", "screenshot", "open_url", "read_file", "write_file", "type_text", "notify"] as const;
export const SERVER_KINDS = ["telegram_send", "vk_post", "vk_message", "email_send", "instagram_post"] as const;

const SAFE_KINDS = new Set<string>(["screenshot", "open_url", "read_file", "notify"]);

export type TaskInput = {
  kind: string;
  title: string;
  payload: Record<string, unknown>;
};

export function isServerKind(kind: string) {
  return (SERVER_KINDS as readonly string[]).includes(kind);
}

export function isKnownKind(kind: string) {
  return isServerKind(kind) || (DEVICE_KINDS as readonly string[]).includes(kind);
}

export async function createTask(input: TaskInput) {
  const s = await getSettings();
  if (s.paused) throw new Error("Альфред на паузе (аварийная остановка). Снимите паузу в настройках.");
  if (!isKnownKind(input.kind)) throw new Error(`Неизвестный тип действия: ${input.kind}`);

  const target = isServerKind(input.kind) ? "server" : "device";
  const risky = !SAFE_KINDS.has(input.kind);
  const needsApproval = s.autonomy === "ask_all" || (s.autonomy === "ask_risky" && risky);

  let deviceId: number | null = null;
  if (target === "device") {
    const [d] = await db.select().from(devices).orderBy(desc(devices.lastSeen)).limit(1);
    deviceId = d?.id ?? null;
  }

  const [task] = await db
    .insert(tasks)
    .values({
      target,
      kind: input.kind,
      title: input.title,
      payload: input.payload,
      deviceId,
      risky,
      status: needsApproval ? "pending_approval" : "queued",
    })
    .returning();

  if (!needsApproval && target === "server") return executeServerTask(task.id);
  return task;
}

export async function executeServerTask(id: number) {
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!task) throw new Error("Задача не найдена");
  const s = await getSettings();
  if (s.paused) throw new Error("Альфред на паузе");
  await db.update(tasks).set({ status: "running", updatedAt: new Date() }).where(eq(tasks.id, id));
  try {
    const result = await runConnectorAction(task.kind, task.payload);
    const [done] = await db
      .update(tasks)
      .set({ status: "done", result, updatedAt: new Date() })
      .where(eq(tasks.id, id))
      .returning();
    return done;
  } catch (e) {
    const [failed] = await db
      .update(tasks)
      .set({ status: "failed", result: e instanceof Error ? e.message : String(e), updatedAt: new Date() })
      .where(eq(tasks.id, id))
      .returning();
    return failed;
  }
}

export async function approveTask(id: number) {
  const s = await getSettings();
  if (s.paused) throw new Error("Альфред на паузе");
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!task || task.status !== "pending_approval") throw new Error("Задача не ждёт подтверждения");
  if (task.target === "server") return executeServerTask(id);
  const [updated] = await db
    .update(tasks)
    .set({ status: "queued", updatedAt: new Date() })
    .where(eq(tasks.id, id))
    .returning();
  return updated;
}

export async function rejectTask(id: number) {
  const [updated] = await db
    .update(tasks)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(eq(tasks.id, id))
    .returning();
  return updated;
}
