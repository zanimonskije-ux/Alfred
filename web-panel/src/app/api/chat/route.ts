import { asc } from "drizzle-orm";
import { db } from "@/db";
import { messages } from "@/db/schema";
import { guard } from "@/lib/auth";
import { clearChat, handleUserMessage, llmEnabled } from "@/lib/brain";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const rows = await db.select().from(messages).orderBy(asc(messages.id));
  return Response.json({ messages: rows.slice(-100), llm: llmEnabled() });
}

export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const { text } = (await req.json().catch(() => ({}))) as { text?: string };
  if (!text?.trim()) return Response.json({ error: "empty" }, { status: 400 });
  await handleUserMessage(text.trim().slice(0, 4000));
  return Response.json({ ok: true });
}

export async function DELETE() {
  const denied = await guard();
  if (denied) return denied;
  await clearChat();
  return Response.json({ ok: true });
}
