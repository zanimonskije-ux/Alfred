import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { authDevice, getSettings } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Live screen frames pushed by the agent while "watch" mode is on. */
export async function POST(req: Request) {
  const device = await authDevice(req);
  if (!device) return Response.json({ error: "unauthorized" }, { status: 401 });
  const s = await getSettings();
  if (s.paused || !device.watch) return Response.json({ ok: false, watch: false });
  const { image } = (await req.json().catch(() => ({}))) as { image?: string };
  if (!image?.startsWith("data:image/")) return Response.json({ error: "bad image" }, { status: 400 });
  await db.update(devices).set({ lastScreen: image, lastScreenAt: new Date() }).where(eq(devices.id, device.id));
  return Response.json({ ok: true });
}
