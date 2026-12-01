import { guard } from "@/lib/auth";
import { telegramSend, telegramStatus } from "@/lib/connectors";

export const dynamic = "force-dynamic";

/** Состояние Telegram: настроен ли бот и доступен ли api.telegram.org (включён ли VPN). */
export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  return Response.json(await telegramStatus());
}

/** Тестовое сообщение от бота — проверка, что VPN включён и всё работает. */
export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { text?: string };
  const text = (body.text ?? "").trim().slice(0, 4000) || "Альфред на связи, сэр. Тестовое сообщение.";
  try {
    const result = await telegramSend({ text });
    return Response.json({ ok: true, result });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
