import { db } from "@/db";
import { connectors } from "@/db/schema";
import { guard } from "@/lib/auth";
import { PROVIDERS, type Provider } from "@/lib/connectors";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";
const MASK = "••••••••";

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const rows = await db.select().from(connectors);
  const out = (Object.keys(PROVIDERS) as Provider[]).map((p) => {
    const row = rows.find((r) => r.provider === p);
    const config: Record<string, string> = {};
    for (const f of PROVIDERS[p].fields) {
      const v = row?.config[f.key] ?? "";
      config[f.key] = f.secret && v ? MASK : v;
    }
    return {
      provider: p,
      label: PROVIDERS[p].label,
      hint: PROVIDERS[p].hint,
      fields: PROVIDERS[p].fields,
      config,
      connected: !!row && row.enabled && Object.values(row.config).some(Boolean),
      enabled: row?.enabled ?? false,
    };
  });
  return Response.json({ connectors: out });
}

export async function PUT(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as {
    provider?: Provider;
    config?: Record<string, string>;
    enabled?: boolean;
  };
  if (!body.provider || !(body.provider in PROVIDERS)) return Response.json({ error: "bad provider" }, { status: 400 });
  const [existing] = await db.select().from(connectors).where(eq(connectors.provider, body.provider));
  const config: Record<string, string> = {};
  for (const f of PROVIDERS[body.provider].fields) {
    const incoming = body.config?.[f.key];
    config[f.key] = incoming === MASK || incoming === undefined ? (existing?.config[f.key] ?? "") : incoming.trim();
  }
  await db
    .insert(connectors)
    .values({ provider: body.provider, config, enabled: body.enabled ?? true })
    .onConflictDoUpdate({
      target: connectors.provider,
      set: { config, enabled: body.enabled ?? true, updatedAt: new Date() },
    });
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const provider = new URL(req.url).searchParams.get("provider");
  if (!provider) return Response.json({ error: "bad request" }, { status: 400 });
  await db.delete(connectors).where(eq(connectors.provider, provider));
  return Response.json({ ok: true });
}
