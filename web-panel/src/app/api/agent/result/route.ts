import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, tasks } from "@/db/schema";
import { authDevice } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const device = await authDevice(req);
  if (!device) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { id?: number; ok?: boolean; result?: string; image?: string };
  if (!body.id) return Response.json({ error: "bad request" }, { status: 400 });

  const image = body.image?.startsWith("data:image/") ? body.image : null;
  const [updated] = await db
    .update(tasks)
    .set({
      status: body.ok ? "done" : "failed",
      result: (body.result ?? "").slice(0, 20000),
      image,
      updatedAt: new Date(),
    })
    .where(and(eq(tasks.id, body.id), eq(tasks.deviceId, device.id), eq(tasks.status, "running")))
    .returning({ id: tasks.id });

  if (updated && image) {
    await db.update(devices).set({ lastScreen: image, lastScreenAt: new Date() }).where(eq(devices.id, device.id));
  }
  return Response.json({ ok: !!updated });
}
