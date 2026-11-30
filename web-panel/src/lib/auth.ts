import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { devices, sessions, settings } from "@/db/schema";

export const SESSION_COOKIE = "alfred_session";
const SESSION_DAYS = 30;

export async function getSettings() {
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  return row;
}

export function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString("hex");
}

export function newSalt() {
  return randomBytes(16).toString("hex");
}

export async function verifyPassword(password: string) {
  const s = await getSettings();
  if (!s.passwordHash || !s.passwordSalt) return false;
  const a = Buffer.from(hashPassword(password, s.passwordSalt), "hex");
  const b = Buffer.from(s.passwordHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function createSession() {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await db.insert(sessions).values({ token, expiresAt });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await db.delete(sessions).where(eq(sessions.token, token));
  jar.delete(SESSION_COOKIE);
}

export async function isAuthed() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  const [row] = await db.select().from(sessions).where(eq(sessions.token, token));
  return !!row && row.expiresAt > new Date();
}

/** Returns a 401 Response if the dashboard user is not logged in. */
export async function guard(): Promise<Response | null> {
  if (await isAuthed()) return null;
  return Response.json({ error: "unauthorized" }, { status: 401 });
}

export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** Authenticates a local agent via `Authorization: Bearer <token>`. */
export async function authDevice(req: Request) {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const [device] = await db.select().from(devices).where(eq(devices.tokenHash, sha256(token)));
  return device ?? null;
}
