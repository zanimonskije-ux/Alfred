import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { guard } from "@/lib/auth";
import { dataUrlResponse } from "@/lib/image";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await guard();
  if (denied) return denied;
  const { id } = await ctx.params;
  const [row] = await db.select({ s: devices.lastScreen }).from(devices).where(eq(devices.id, Number(id)));
  return dataUrlResponse(row?.s);
}
