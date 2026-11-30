import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { guard } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await guard();
  if (denied) return denied;
  const { id } = await ctx.params;
  const { watch } = (await req.json().catch(() => ({}))) as { watch?: boolean };
  if (typeof watch !== "boolean") return Response.json({ error: "bad request" }, { status: 400 });
  await db.update(devices).set({ watch }).where(eq(devices.id, Number(id)));
  return Response.json({ ok: true });
}

/** Revoke a laptop: its token stops working immediately. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await guard();
  if (denied) return denied;
  const { id } = await ctx.params;
  await db.delete(devices).where(eq(devices.id, Number(id)));
  return Response.json({ ok: true });
}
