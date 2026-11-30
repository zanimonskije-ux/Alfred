import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings, tasks } from "@/db/schema";
import { getSettings, guard } from "@/lib/auth";
import { inArray } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const s = await getSettings();
  return Response.json({ autonomy: s.autonomy, paused: s.paused });
}

export async function PUT(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { autonomy?: string; paused?: boolean };
  const patch: Partial<{ autonomy: string; paused: boolean }> = {};
  if (body.autonomy && ["ask_all", "ask_risky", "auto"].includes(body.autonomy)) patch.autonomy = body.autonomy;
  if (typeof body.paused === "boolean") patch.paused = body.paused;
  await getSettings();
  if (Object.keys(patch).length) await db.update(settings).set(patch).where(eq(settings.id, 1));
  // Kill switch: cancel everything that has not finished yet.
  if (patch.paused) {
    await db
      .update(tasks)
      .set({ status: "rejected", result: "Отменено аварийной остановкой", updatedAt: new Date() })
      .where(inArray(tasks.status, ["queued", "pending_approval", "running"]));
  }
  const s = await getSettings();
  return Response.json({ autonomy: s.autonomy, paused: s.paused });
}
