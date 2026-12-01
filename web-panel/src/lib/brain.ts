import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, messages, tasks } from "@/db/schema";
import { createTask, type TaskInput } from "@/lib/tasks";

type ToolDef = {
  name: string;
  description: string;
  properties: Record<string, { type: "string" | "boolean"; description: string }>;
  required: string[];
  title: (a: Record<string, string>) => string;
};

const str = (description: string) => ({ type: "string" as const, description });

const TOOLS: ToolDef[] = [
  {
    name: "alfred_skill",
    description: "Передать команду голосовому ядру Альфреда на ПК (сообщения в ВК, личная память, локальные навыки, озвучка голосом).",
    properties: { command: str("Текст команды для Альфреда"), speak: { type: "boolean" as const, description: "Озвучить ли ответ голосом" } },
    required: ["command"],
    title: (a) => `Альфред (навык): ${a.command}`,
  },
  {
    name: "shell",
    description: "Выполнить shell-команду на ноутбуке пользователя и вернуть вывод.",
    properties: { command: str("Команда для shell"), cwd: str("Рабочая папка (необязательно)") },
    required: ["command"],
    title: (a) => `Команда: ${a.command}`,
  },
  {
    name: "screenshot",
    description: "Сделать свежий снимок экрана ноутбука.",
    properties: {},
    required: [],
    title: () => "Снимок экрана",
  },
  {
    name: "open_url",
    description: "Открыть ссылку в браузере на ноутбуке.",
    properties: { url: str("URL") },
    required: ["url"],
    title: (a) => `Открыть ${a.url}`,
  },
  {
    name: "read_file",
    description: "Прочитать текстовый файл на ноутбуке.",
    properties: { path: str("Путь к файлу") },
    required: ["path"],
    title: (a) => `Прочитать ${a.path}`,
  },
  {
    name: "write_file",
    description: "Записать текст в файл на ноутбуке (перезаписывает).",
    properties: { path: str("Путь к файлу"), content: str("Содержимое") },
    required: ["path", "content"],
    title: (a) => `Записать ${a.path}`,
  },
  {
    name: "type_text",
    description: "Напечатать текст в активном окне на ноутбуке, как с клавиатуры.",
    properties: { text: str("Текст") },
    required: ["text"],
    title: (a) => `Напечатать: ${a.text.slice(0, 60)}`,
  },
  {
    name: "notify",
    description: "Показать уведомление на ноутбуке.",
    properties: { message: str("Текст уведомления") },
    required: ["message"],
    title: (a) => `Уведомление: ${a.message.slice(0, 60)}`,
  },
  {
    name: "telegram_send",
    description: "Отправить сообщение в Telegram от имени бота.",
    properties: { text: str("Текст"), chatId: str("Chat ID (если не указан — по умолчанию)") },
    required: ["text"],
    title: (a) => `Telegram: ${a.text.slice(0, 60)}`,
  },
  {
    name: "vk_post",
    description: "Опубликовать запись на стене ВКонтакте.",
    properties: { message: str("Текст записи"), ownerId: str("owner_id стены (необязательно)") },
    required: ["message"],
    title: (a) => `ВК пост: ${a.message.slice(0, 60)}`,
  },
  {
    name: "vk_message",
    description: "Отправить личное сообщение во ВКонтакте.",
    properties: { userId: str("id получателя"), message: str("Текст") },
    required: ["userId", "message"],
    title: (a) => `ВК сообщение ${a.userId}: ${a.message.slice(0, 50)}`,
  },
  {
    name: "email_send",
    description: "Отправить письмо с подключённой почты.",
    properties: { to: str("Адрес получателя"), subject: str("Тема"), body: str("Текст письма") },
    required: ["to", "subject", "body"],
    title: (a) => `Письмо → ${a.to}: ${a.subject}`,
  },
  {
    name: "instagram_post",
    description: "Опубликовать фото в Instagram по публичной ссылке на изображение.",
    properties: { imageUrl: str("Публичный URL фото"), caption: str("Подпись") },
    required: ["imageUrl", "caption"],
    title: (a) => `Instagram: ${a.caption.slice(0, 60)}`,
  },
];

const SYSTEM = `Ты — Альфред, личный ИИ-помощник владельца. Отвечай по-русски, коротко и по делу.
Ты управляешь его ноутбуком и аккаунтами через инструменты. Любое действие становится задачей: владелец может подтвердить её в панели.
Правила: не выдумывай результаты — реальный вывод команд и снимки появятся после выполнения. Если нужно увидеть экран — вызови screenshot.
Тексты постов и писем, которые владелец не продиктовал, сначала предложи, а не отправляй. Никогда не выполняй разрушительные команды (удаление данных, форматирование) без прямой просьбы владельца.`;

function llmConfig() {
  const key = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return null;
  return {
    key,
    base: (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    model: process.env.LLM_MODEL || "gpt-4o-mini",
  };
}

export function llmEnabled() {
  return !!llmConfig();
}

async function addMessage(role: "user" | "assistant", content: string) {
  await db.insert(messages).values({ role, content });
}

const HELP = `Нет ключа LLM — работаю в режиме команд:
/sh <команда> — выполнить в терминале ноутбука
/screen — снимок экрана
/open <url> — открыть ссылку
/tg <текст> — отправить в Telegram
/vk <текст> — пост во ВКонтакте
/mail <кому> | <тема> | <текст> — письмо
/ig <url фото> | <подпись> — пост в Instagram
/type <текст> — напечатать в активном окне
Чтобы Альфред понимал обычную речь, добавьте LLM_API_KEY (OpenAI-совместимый API) в переменные окружения.`;

function parseSlash(text: string): TaskInput | null {
  const m = text.match(/^\/(\w+)\s*([\s\S]*)$/);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const rest = m[2].trim();
  const parts = rest.split("|").map((p) => p.trim());
  switch (cmd) {
    case "sh":
      return rest ? { kind: "shell", title: `Команда: ${rest}`, payload: { command: rest } } : null;
    case "screen":
      return { kind: "screenshot", title: "Снимок экрана", payload: {} };
    case "open":
      return rest ? { kind: "open_url", title: `Открыть ${rest}`, payload: { url: rest } } : null;
    case "tg":
      return rest ? { kind: "telegram_send", title: `Telegram: ${rest.slice(0, 60)}`, payload: { text: rest } } : null;
    case "vk":
      return rest ? { kind: "vk_post", title: `ВК пост: ${rest.slice(0, 60)}`, payload: { message: rest } } : null;
    case "mail":
      return parts.length >= 3
        ? {
            kind: "email_send",
            title: `Письмо → ${parts[0]}: ${parts[1]}`,
            payload: { to: parts[0], subject: parts[1], body: parts.slice(2).join(" | ") },
          }
        : null;
    case "ig":
      return parts.length >= 2
        ? {
            kind: "instagram_post",
            title: `Instagram: ${parts[1].slice(0, 60)}`,
            payload: { imageUrl: parts[0], caption: parts.slice(1).join(" | ") },
          }
        : null;
    case "type":
      return rest ? { kind: "type_text", title: `Напечатать: ${rest.slice(0, 60)}`, payload: { text: rest } } : null;
    default:
      return null;
  }
}

async function runTaskSafely(input: TaskInput) {
  try {
    const t = await createTask(input);
    const note =
      t.status === "pending_approval" ? "ждёт вашего подтверждения" : t.status === "done" ? "выполнено" : t.status === "failed" ? `ошибка: ${t.result}` : "поставлено в очередь";
    return `• ${input.title} — ${note}`;
  } catch (e) {
    return `• ${input.title} — не создано: ${e instanceof Error ? e.message : String(e)}`;
  }
}

export async function handleUserMessage(text: string): Promise<void> {
  await addMessage("user", text);
  const cfg = llmConfig();

  if (!cfg) {
    if (text.startsWith("/")) {
      const input = parseSlash(text);
      if (input) {
        await addMessage("assistant", await runTaskSafely(input));
        return;
      }
    }
    await addMessage("assistant", HELP);
    return;
  }

  const history = (await db.select().from(messages).orderBy(desc(messages.id)).limit(20)).reverse();
  const recent = await db.select().from(tasks).orderBy(desc(tasks.id)).limit(8);
  const [device] = await db.select().from(devices).orderBy(desc(devices.lastSeen)).limit(1);

  const online = device?.lastSeen && Date.now() - device.lastSeen.getTime() < 30_000;
  const context =
    `Ноутбук: ${device ? `${device.name} (${device.platform ?? "?"}) — ${online ? "онлайн" : "оффлайн"}` : "не подключён"}.\n` +
    `Последние задачи:\n` +
    (recent.length
      ? recent
          .reverse()
          .map((t) => `#${t.id} [${t.status}] ${t.title}${t.result ? `\n   результат: ${t.result.slice(0, 800)}` : ""}`)
          .join("\n")
      : "нет");

  type Msg = { role: string; content: unknown };
  const chat: Msg[] = [
    { role: "system", content: `${SYSTEM}\n\n${context}` },
    ...history.map((m) => ({ role: m.role, content: m.content })),
  ];

  // Give the model eyes: attach the freshest screen frame (<2 min old).
  if (device?.lastScreen && device.lastScreenAt && Date.now() - device.lastScreenAt.getTime() < 120_000) {
    chat.push({
      role: "user",
      content: [
        { type: "text", text: "(Автоматически) Текущий экран ноутбука:" },
        { type: "image_url", image_url: { url: device.lastScreen } },
      ],
    });
  }

  let reply = "";
  try {
    const res = await fetch(`${cfg.base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: chat,
        tools: TOOLS.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: { type: "object", properties: t.properties, required: t.required },
          },
        })),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
    const msg = data.choices?.[0]?.message;
    reply = (msg?.content as string | null) ?? "";
    const calls: { function: { name: string; arguments: string } }[] = msg?.tool_calls ?? [];
      if (!calls.length && typeof msg?.content === "string") { const m = msg.content.match(/\{\s*"name"\s*:\s*"(["]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*\})\s*\}/); if (m) calls.push({ function: { name: m[1], arguments: m[2] } }); }
      if (!calls.length && typeof msg?.content === "string") { const m = msg.content.match(/\{\s*"name"\s*:\s*"(["]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*\})\s*\}/); if (m) calls.push({ function: { name: m[1], arguments: m[2] } }); }
    const lines: string[] = [];
    for (const call of calls) {
      const tool = TOOLS.find((t) => t.name === call.function.name);
      if (!tool) continue;
      let args: Record<string, string> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* ignore malformed args */
      }
      for (const k of tool.required) args[k] = String(args[k] ?? "");
      lines.push(await runTaskSafely({ kind: tool.name, title: tool.title(args), payload: args }));
    }
    if (lines.length) reply = `${reply}${reply ? "\n\n" : ""}${lines.join("\n")}`;
    if (!reply) reply = "Готово.";
  } catch (e) {
    reply = `Не удалось обратиться к LLM: ${e instanceof Error ? e.message : String(e)}`;
  }
  await addMessage("assistant", reply);
}

export async function clearChat() {
  await db.delete(messages).where(eq(messages.role, "user"));
  await db.delete(messages).where(eq(messages.role, "assistant"));
}
