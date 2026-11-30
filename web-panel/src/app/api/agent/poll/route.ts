import { and, asc, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { devices, tasks } from "@/db/schema";
import { authDevice, getSettings } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Called by the local agent every couple of seconds. Also acts as heartbeat. */
export async function POST(req: Request) {
  const device = await authDevice(req);
  if (!device) return Response.json({ error: "unauthorized" }, { status: 401 });
  const info = (await req.json().catch(() => ({}))) as { platform?: string; hostname?: string };

  await db
    .update(devices)
    .set({
      lastSeen: new Date(),
      platform: info.platform?.slice(0, 40) ?? device.platform,
      hostname: info.hostname?.slice(0, 80) ?? device.hostname,
    })
    .where(eq(devices.id, device.id));

  const s = await getSettings();
  if (s.paused) return Response.json({ paused: true, watch: false, task: null });

  // Atomically claim the next queued task for this device.
  const [next] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.target, "device"),
        eq(tasks.status, "queued"),
        or(isNull(tasks.deviceId), eq(tasks.deviceId, device.id)),
      ),
    )
    .orderBy(asc(tasks.id))
    .limit(1);

  let task = null;
  if (next) {
    const [claimed] = await db
      .update(tasks)
      .set({ status: "running", deviceId: device.id, updatedAt: new Date() })
      .where(and(eq(tasks.id, next.id), eq(tasks.status, "queued")))
      .returning({ id: tasks.id, kind: tasks.kind, payload: tasks.payload });
    task = claimed ?? null;
  }

  return Response.json({ paused: false, watch: device.watch, task });
}
