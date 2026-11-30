import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import {
  createSession,
  destroySession,
  getSettings,
  guard,
  hashPassword,
  isAuthed,
  newSalt,
  verifyPassword,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

const attempts = new Map<string, { count: number; until: number }>();

function throttle(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const entry = attempts.get(ip);
  if (entry && entry.until > Date.now() && entry.count >= 5) return { ip, blocked: true };
  return { ip, blocked: false };
}

function fail(ip: string) {
  const e = attempts.get(ip);
  const count = e && e.until > Date.now() ? e.count + 1 : 1;
  attempts.set(ip, { count, until: Date.now() + 5 * 60_000 });
}

export async function GET() {
  const s = await getSettings();
  return Response.json({ configured: !!s.passwordHash, authed: await isAuthed() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; password?: string; newPassword?: string };
  const password = body.password ?? "";

  if (body.action === "logout") {
    await destroySession();
    return Response.json({ ok: true });
  }

  if (body.action === "change") {
    const denied = await guard();
    if (denied) return denied;
    if (!(await verifyPassword(password))) return Response.json({ error: "Неверный текущий пароль" }, { status: 403 });
    const np = body.newPassword ?? "";
    if (np.length < 8) return Response.json({ error: "Новый пароль — минимум 8 символов" }, { status: 400 });
    const salt = newSalt();
    await db.update(settings).set({ passwordHash: hashPassword(np, salt), passwordSalt: salt }).where(eq(settings.id, 1));
    return Response.json({ ok: true });
  }

  const s = await getSettings();

  if (body.action === "setup") {
    if (s.passwordHash) return Response.json({ error: "Пароль уже задан" }, { status: 409 });
    if (password.length < 8) return Response.json({ error: "Пароль — минимум 8 символов" }, { status: 400 });
    const salt = newSalt();
    await db.update(settings).set({ passwordHash: hashPassword(password, salt), passwordSalt: salt }).where(eq(settings.id, 1));
    await createSession();
    return Response.json({ ok: true });
  }

  if (body.action === "login") {
    const { ip, blocked } = throttle(req);
    if (blocked) return Response.json({ error: "Слишком много попыток. Подождите 5 минут." }, { status: 429 });
    if (!(await verifyPassword(password))) {
      fail(ip);
      return Response.json({ error: "Неверный пароль" }, { status: 401 });
    }
    attempts.delete(ip);
    await createSession();
    return Response.json({ ok: true });
  }

  return Response.json({ error: "bad request" }, { status: 400 });
}
