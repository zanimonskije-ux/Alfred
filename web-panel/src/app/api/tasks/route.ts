import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { tasks } from "@/db/schema";
import { guard } from "@/lib/auth";
import { createTask } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const rows = await db
    .select({
      id: tasks.id,
      target: tasks.target,
      kind: tasks.kind,
      title: tasks.title,
      payload: tasks.payload,
      status: tasks.status,
      risky: tasks.risky,
      result: tasks.result,
      hasImage: sql<boolean>`${tasks.image} is not null`,
      createdAt: tasks.createdAt,
      updatedAt: tasks.updatedAt,
    })
    .from(tasks)
    .orderBy(desc(tasks.id))
    .limit(60);
  return Response.json({ tasks: rows });
}

/** Manually create a task from the UI (e.g. the "take screenshot" button). */
export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { kind?: string; title?: string; payload?: Record<string, unknown> };
  if (!body.kind) return Response.json({ error: "kind required" }, { status: 400 });
  try {
    const task = await createTask({ kind: body.kind, title: body.title ?? body.kind, payload: body.payload ?? {} });
    return Response.json({ task });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "error" }, { status: 400 });
  }
}
