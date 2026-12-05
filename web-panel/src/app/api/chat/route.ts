import { asc } from "drizzle-orm";
import { db } from "@/db";
import { messages } from "@/db/schema";
import { guard } from "@/lib/auth";
import { clearChat, llmEnabled, runAgent, type ChatEvent } from "@/lib/brain";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const rows = await db.select().from(messages).orderBy(asc(messages.id));
  return Response.json({ messages: rows.slice(-100), llm: llmEnabled() });
}

/**
 * Ответ стримится как NDJSON: по одному JSON-событию в строке
 * (token / phase / tool / error / done). Первый токен приходит сразу, без ожидания всего ответа.
 */
export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const { text } = (await req.json().catch(() => ({}))) as { text?: string };
  if (!text?.trim()) return Response.json({ error: "empty" }, { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const emit = (e: ChatEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          closed = true;
        }
      };
      try {
        await runAgent(text.trim().slice(0, 8000), emit);
      } catch (e) {
        emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
        emit({ type: "done" });
      }
      if (!closed) {
        closed = true;
        try {
          controller.close();
        } catch {
          /* уже закрыт */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

export async function DELETE() {
  const denied = await guard();
  if (denied) return denied;
  await clearChat();
  return Response.json({ ok: true });
}
