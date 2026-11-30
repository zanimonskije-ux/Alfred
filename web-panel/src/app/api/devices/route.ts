import { randomBytes } from "node:crypto";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { guard, sha256 } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const rows = await db
    .select({
      id: devices.id,
      name: devices.name,
      platform: devices.platform,
      hostname: devices.hostname,
      watch: devices.watch,
      lastSeen: devices.lastSeen,
      lastScreenAt: devices.lastScreenAt,
      createdAt: devices.createdAt,
    })
    .from(devices)
    .orderBy(desc(devices.id));
  return Response.json({ devices: rows, now: Date.now() });
}

/** Pair a new laptop. The token is returned exactly once. */
export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const { name } = (await req.json().catch(() => ({}))) as { name?: string };
  const token = `alf_${randomBytes(24).toString("hex")}`;
  const [device] = await db
    .insert(devices)
    .values({ name: name?.trim().slice(0, 60) || "Мой ноутбук", tokenHash: sha256(token) })
    .returning({ id: devices.id, name: devices.name });
  return Response.json({ device, token });
}
