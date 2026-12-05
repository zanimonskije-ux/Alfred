import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, memories, messages, tasks } from "@/db/schema";
import { createTask, isServerKind, type TaskInput } from "@/lib/tasks";
import { fetchPageText, webSearch } from "@/lib/web";

/* ────────────────────────────────────────────────────────────────────────────
 * Альфред — агентный мозг в стиле Claude Code:
 *   понять задачу → вызвать инструменты (параллельно) → прочитать реальный результат →
 *   исправиться при ошибке → дать короткий точный ответ.
 * Ответ стримится токен за токеном, результаты инструментов возвращаются модели
 * в том же цикле (раньше действие ставилось в очередь «вслепую», без результата).
 * ──────────────────────────────────────────────────────────────────────────── */

export type ChatEvent =
  | { type: "token"; text: string }
  | { type: "phase"; phase: "thinking" | "tool" | "speaking" }
  | { type: "tool"; id: string; name: string; title: string; state: "running" | "done" | "failed" | "pending"; result?: string }
  | { type: "error"; message: string }
  | { type: "done" };

type Emit = (e: ChatEvent) => void;

type ToolDef = {
  name: string;
  description: string;
  properties: Record<string, { type: "string" | "boolean"; description: string }>;
  required: string[];
  title: (a: Record<string, string>) => string;
  /** выполняется прямо на сервере, мгновенно */
  local?: boolean;
};

const str = (description: string) => ({ type: "string" as const, description });

const TOOLS: ToolDef[] = [
  {
    name: "web_search",
    description:
      "Поиск в интернете. Используй для всего, что могло измениться или чего ты не знаешь точно: новости, цены, версии, факты, события. Возвращает заголовки, ссылки и сниппеты.",
    properties: { query: str("Поисковый запрос (лучше короткий и конкретный)") },
    required: ["query"],
    title: (a) => `Поиск: ${a.query}`,
    local: true,
  },
  {
    name: "fetch_url",
    description:
      "Скачать страницу или API по публичной ссылке и получить её текст. Погода: https://wttr.in/Moscow?format=3&lang=ru . Курс валют: https://www.cbr-xml-daily.ru/daily_json.js",
    properties: { url: str("Полный http(s) адрес") },
    required: ["url"],
    title: (a) => `Чтение: ${a.url}`,
    local: true,
  },
  {
    name: "remember",
    description:
      "Сохранить в долговременную память устойчивый факт о владельце, его предпочтениях, людях, правилах («запомни…»). Один короткий факт — одна запись.",
    properties: { fact: str("Факт одним предложением") },
    required: ["fact"],
    title: (a) => `Запомнить: ${a.fact.slice(0, 60)}`,
    local: true,
  },
  {
    name: "forget",
    description: "Удалить из памяти запись, которая устарела или неверна. Передай её текст (или часть).",
    properties: { fact: str("Текст или фрагмент записи") },
    required: ["fact"],
    title: (a) => `Забыть: ${a.fact.slice(0, 60)}`,
    local: true,
  },
  {
    name: "shell",
    description:
      "Выполнить команду в терминале ноутбука владельца и получить вывод. Windows: команды идут через cmd.exe, для PowerShell пиши powershell -NoProfile -Command \"...\". Таймаут 60 с. Для проверки результата читай вывод.",
    properties: { command: str("Команда"), cwd: str("Рабочая папка (необязательно)") },
    required: ["command"],
    title: (a) => `Команда: ${a.command}`,
  },
  {
    name: "screenshot",
    description: "Сделать свежий снимок экрана ноутбука и увидеть его. Вызывай, когда нужно понять, что происходит на экране.",
    properties: {},
    required: [],
    title: () => "Снимок экрана",
  },
  {
    name: "open_url",
    description: "Открыть ссылку в браузере на ноутбуке владельца.",
    properties: { url: str("URL") },
    required: ["url"],
    title: (a) => `Открыть ${a.url}`,
  },
  {
    name: "read_file",
    description: "Прочитать текстовый файл на ноутбуке (до 100 КБ).",
    properties: { path: str("Путь к файлу") },
    required: ["path"],
    title: (a) => `Прочитать ${a.path}`,
  },
  {
    name: "write_file",
    description: "Записать текст в файл на ноутбуке (перезаписывает целиком, создаёт папки).",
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
    name: "alfred_skill",
    description:
      "Передать команду голосовому ядру Альфреда на ПК (сообщения в ВК, локальные навыки, озвучка голосом). Только если задачу нельзя решить другими инструментами.",
    properties: { command: str("Текст команды для Альфреда"), speak: { type: "boolean", description: "Озвучить ли ответ голосом" } },
    required: ["command"],
    title: (a) => `Альфред (навык): ${a.command}`,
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

const SYSTEM = `Ты — Альфред, личный ИИ-агент и дворецкий владельца. Ты работаешь как опытный инженер-агент: не рассуждаешь о том, что «можно было бы сделать», а делаешь это инструментами и проверяешь результат.

КАК ТЫ РАБОТАЕШЬ
1. Сначала пойми цель. Если запрос однозначен — действуй сразу, без уточняющих вопросов. Спрашивай только когда без ответа нельзя продолжить или действие необратимо.
2. Сложную задачу разбей на шаги и иди по ним сам: вызвал инструмент → прочитал результат → решил, что дальше. Независимые вызовы делай ПАРАЛЛЕЛЬНО в одном ответе.
3. Результат инструмента — единственный источник правды. Никогда не выдумывай вывод команд, содержимое файлов, цены, новости, погоду. Не знаешь или могло устареть — web_search / fetch_url.
4. Ошибка — не конец. Прочитай её, измени подход (другая команда, другой путь, другой источник) и повтори. Сдавайся, только когда реально попробовал альтернативы, и честно скажи, что именно не вышло.
5. Прежде чем что-то менять на компьютере, сначала посмотри (ls/dir, read_file). После изменения — проверь, что получилось.
6. Устойчивые факты о владельце, людях, предпочтения, «запомни…» — сохраняй через remember. Устаревшее — forget.

ГРАНИЦЫ
• Разрушительные действия (удаление, форматирование, остановка процессов, смена системных настроек) — только по прямой просьбе владельца.
• Тексты постов и писем, которые владелец не продиктовал, сначала предложи, а не отправляй.
• Если действие «ждёт подтверждения» — не повторяй его, коротко сообщи владельцу, что нужно подтвердить его в панели.
• Если ноутбук оффлайн — так и скажи; для веб-вопросов ноутбук не нужен.

СТИЛЬ ОТВЕТА
• По-русски, коротко и по делу: сначала результат или ответ, потом (если нужно) одна-две детали. Без воды, без пересказа своих шагов, без «конечно!».
• Вежливый британский дворецкий, лёгкая ирония уместна, обращение «сэр» — изредка, не в каждой фразе.
• Простая разметка: короткие списки и \`код\` для команд. Длинные портянки не нужны.`;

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
Чтобы Альфред понимал обычную речь и сам выполнял сложные задачи, добавьте LLM_API_KEY (OpenAI-совместимый API) в переменные окружения.`;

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

/* ───────────────────────── выполнение инструментов ───────────────────────── */

type ToolOutcome = { text: string; image?: string; state: "done" | "failed" | "pending"; blocked?: boolean };

const clip = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n * 0.7)}\n…[обрезано]…\n${s.slice(-n * 0.3)}` : s);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Ждёт, пока локальный агент выполнит задачу (опрос БД каждые 250 мс). */
async function waitForTask(id: number, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const [t] = await db.select().from(tasks).where(eq(tasks.id, id));
    if (!t) return null;
    if (t.status === "done" || t.status === "failed" || t.status === "rejected") return t;
    if (t.status === "pending_approval") return t;
    if (Date.now() > until) return t;
    await sleep(250);
  }
}

async function runTool(tool: ToolDef, args: Record<string, string>): Promise<ToolOutcome> {
  switch (tool.name) {
    case "web_search":
      return { text: await webSearch(args.query), state: "done" };
    case "fetch_url":
      return { text: await fetchPageText(args.url), state: "done" };
    case "remember": {
      const fact = args.fact.trim().slice(0, 400);
      if (!fact) return { text: "Пустой факт.", state: "failed" };
      await db.insert(memories).values({ fact }).onConflictDoNothing();
      return { text: "Запомнил.", state: "done" };
    }
    case "forget": {
      const needle = args.fact.trim().toLowerCase();
      const all = await db.select().from(memories);
      const hit = all.filter((m) => needle && m.fact.toLowerCase().includes(needle));
      for (const m of hit) await db.delete(memories).where(eq(memories.id, m.id));
      return { text: hit.length ? `Удалено записей: ${hit.length}.` : "Такой записи нет.", state: hit.length ? "done" : "failed" };
    }
  }

  // Действия на ноутбуке: не ставим задачу вслепую, если он оффлайн.
  if (!isServerKind(tool.name)) {
    const [d] = await db.select().from(devices).orderBy(desc(devices.lastSeen)).limit(1);
    const online = !!d?.lastSeen && Date.now() - d.lastSeen.getTime() < 15_000;
    if (!d) return { text: "Ноутбук не подключён к панели.", state: "failed" };
    if (!online) return { text: "Ноутбук оффлайн (локальный агент не отвечает). Задача не создана.", state: "failed" };
  }

  let task;
  try {
    task = await createTask({ kind: tool.name, title: tool.title(args), payload: args });
  } catch (e) {
    return { text: `Не создано: ${e instanceof Error ? e.message : String(e)}`, state: "failed" };
  }
  if (task.status === "pending_approval") {
    return {
      text: `Задача #${task.id} создана, но ждёт подтверждения владельца в панели. Не повторяй её; сообщи, что нужно подтвердить.`,
      state: "pending",
      blocked: true,
    };
  }
  if (task.status === "queued" || task.status === "running") {
    const final = await waitForTask(task.id, tool.name === "shell" ? 75_000 : 30_000);
    if (!final) return { text: "Задача пропала.", state: "failed" };
    task = final;
  }
  if (task.status === "pending_approval") return { text: `Задача #${task.id} ждёт подтверждения владельца.`, state: "pending", blocked: true };
  if (task.status === "queued" || task.status === "running")
    return { text: `Задача #${task.id} всё ещё выполняется; результат пока недоступен.`, state: "pending" };
  if (task.status === "rejected") return { text: "Владелец отклонил это действие.", state: "failed", blocked: true };
  const out = clip(task.result ?? (task.status === "done" ? "Выполнено." : "Ошибка без описания."));
  return { text: out, image: task.image ?? undefined, state: task.status === "done" ? "done" : "failed" };
}

/* ───────────────────────── стриминг ответа модели ───────────────────────── */

type ToolCall = { id: string; name: string; arguments: string };
type Msg = { role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string };

async function streamCompletion(
  cfg: NonNullable<ReturnType<typeof llmConfig>>,
  chat: Msg[],
  allowTools: boolean,
  onToken: (t: string) => void,
): Promise<{ content: string; calls: ToolCall[] }> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: chat,
    stream: true,
    temperature: 0.3,
  };
  if (allowTools) {
    body.tools = TOOLS.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: { type: "object", properties: t.properties, required: t.required },
      },
    }));
    body.parallel_tool_calls = true;
  }
  const res = await fetch(`${cfg.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok || !res.body) {
    let detail = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      detail = j?.error?.message ?? detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  const calls: ToolCall[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let json: { choices?: { delta?: { content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        onToken(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0;
        calls[i] ??= { id: "", name: "", arguments: "" };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) calls[i].arguments += tc.function.arguments;
      }
    }
  }
  const real = calls.filter(Boolean);
  // Запасной вариант для моделей, которые пишут вызов функции текстом: {"name": "...", "arguments": {...}}
  if (!real.length && content) {
    const m = content.match(/\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*\})\s*\}/);
    if (m && TOOLS.some((t) => t.name === m[1])) {
      real.push({ id: "", name: m[1], arguments: m[2] });
      content = content.replace(m[0], "").trim();
    }
  }
  real.forEach((c, i) => {
    if (!c.id) c.id = `call_${Date.now().toString(36)}_${i}`;
  });
  return { content, calls: real };
}

/* ───────────────────────── контекст ───────────────────────── */

async function buildContext() {
  const [mems, recent, [device]] = await Promise.all([
    db.select().from(memories).orderBy(desc(memories.id)).limit(60),
    db.select().from(tasks).orderBy(desc(tasks.id)).limit(5),
    db.select().from(devices).orderBy(desc(devices.lastSeen)).limit(1),
  ]);
  const online = !!device?.lastSeen && Date.now() - device.lastSeen.getTime() < 15_000;
  const tz = process.env.ALFRED_TZ || "Europe/Moscow";
  const now = new Intl.DateTimeFormat("ru-RU", { dateStyle: "full", timeStyle: "short", timeZone: tz }).format(new Date());

  const context =
    `Сейчас: ${now} (${tz}).\n` +
    `Ноутбук: ${device ? `${device.name} (${device.platform ?? "?"}${device.hostname ? `, ${device.hostname}` : ""}) — ${online ? "онлайн" : "оффлайн"}` : "не подключён"}.\n` +
    `Память о владельце:\n${mems.length ? mems.reverse().map((m) => `- ${m.fact}`).join("\n") : "- пока пусто"}\n` +
    (recent.length
      ? `Недавние действия:\n${recent
          .reverse()
          .map((t) => `#${t.id} [${t.status}] ${t.title}${t.result ? ` → ${t.result.slice(0, 200).replace(/\s+/g, " ")}` : ""}`)
          .join("\n")}`
      : "");
  return { context, device, online };
}

/* ───────────────────────── главный цикл ───────────────────────── */

const MAX_STEPS = 10;

export async function runAgent(text: string, emit: Emit): Promise<void> {
  const safeEmit: Emit = (e) => {
    try {
      emit(e);
    } catch {
      /* клиент отключился — дорабатываем и сохраняем ответ в БД */
    }
  };

  await addMessage("user", text);
  const cfg = llmConfig();

  if (!cfg) {
    let reply = HELP;
    if (text.startsWith("/")) {
      const input = parseSlash(text);
      if (input) {
        try {
          const t = await createTask(input);
          const note =
            t.status === "pending_approval" ? "ждёт вашего подтверждения" : t.status === "done" ? "выполнено" : t.status === "failed" ? `ошибка: ${t.result}` : "поставлено в очередь";
          reply = `• ${input.title} — ${note}`;
        } catch (e) {
          reply = `• ${input.title} — не создано: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }
    safeEmit({ type: "token", text: reply });
    await addMessage("assistant", reply);
    safeEmit({ type: "done" });
    return;
  }

  safeEmit({ type: "phase", phase: "thinking" });

  // история и контекст читаются параллельно — это экономит время до первого токена
  const [historyRows, ctx] = await Promise.all([
    db.select().from(messages).orderBy(desc(messages.id)).limit(24),
    buildContext(),
  ]);
  const history = historyRows.reverse();

  const chat: Msg[] = [
    { role: "system", content: `${SYSTEM}\n\n${ctx.context}` },
    ...history.map((m) => ({ role: m.role, content: m.content })),
  ];

  // Модели нужны «глаза»: свежий кадр экрана добавляем, только если включено слежение.
  const dev = ctx.device;
  if (dev?.watch && dev.lastScreen && dev.lastScreenAt && Date.now() - dev.lastScreenAt.getTime() < 20_000) {
    chat.push({
      role: "user",
      content: [
        { type: "text", text: "(Автоматически) Текущий экран ноутбука:" },
        { type: "image_url", image_url: { url: dev.lastScreen } },
      ],
    });
  }

  let finalText = "";
  let spoke = false;
  let blocked = false;
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const lastStep = step === MAX_STEPS - 1;
      const { content, calls } = await streamCompletion(cfg, chat, !blocked && !lastStep, (t) => {
        if (!spoke) {
          spoke = true;
          safeEmit({ type: "phase", phase: "speaking" });
        }
        safeEmit({ type: "token", text: t });
      });
      if (content) finalText += (finalText && !finalText.endsWith("\n") ? "\n\n" : "") + content;
      if (!calls.length) break;

      // Сообщение ассистента с вызовами — в протоколе OpenAI, затем результаты.
      chat.push({
        role: "assistant",
        content: content || null,
        tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments || "{}" } })),
      });
      spoke = false;
      safeEmit({ type: "phase", phase: "tool" });

      const outcomes = await Promise.all(
        calls.map(async (call) => {
          const tool = TOOLS.find((t) => t.name === call.name);
          if (!tool) return { call, tool: null, out: { text: `Неизвестный инструмент: ${call.name}`, state: "failed" } as ToolOutcome, args: {} };
          let args: Record<string, string> = {};
          try {
            args = JSON.parse(call.arguments || "{}");
          } catch {
            /* некорректные аргументы — ниже сработает проверка обязательных полей */
          }
          for (const k of tool.required) args[k] = String(args[k] ?? "");
          for (const k of Object.keys(args)) if (typeof args[k] !== "string") args[k] = String(args[k]);
          const title = tool.title(args);
          safeEmit({ type: "tool", id: call.id, name: tool.name, title, state: "running" });
          let out: ToolOutcome;
          try {
            out = await runTool(tool, args);
          } catch (e) {
            out = { text: `Ошибка инструмента: ${e instanceof Error ? e.message : String(e)}`, state: "failed" };
          }
          safeEmit({ type: "tool", id: call.id, name: tool.name, title, state: out.state, result: out.text.slice(0, 600) });
          return { call, tool, out, args };
        }),
      );

      const images: string[] = [];
      for (const { call, out } of outcomes) {
        chat.push({ role: "tool", tool_call_id: call.id, content: out.text });
        if (out.image) images.push(out.image);
        if (out.blocked) blocked = true;
      }
      if (images.length) {
        chat.push({
          role: "user",
          content: [
            { type: "text", text: "(Автоматически) Снимок экрана — результат вызова screenshot:" },
            { type: "image_url", image_url: { url: images[images.length - 1] } },
          ],
        });
      }
    }
    if (!finalText.trim()) {
      finalText = "Готово.";
      safeEmit({ type: "token", text: finalText });
    }
  } catch (e) {
    const msg = `Не удалось обратиться к LLM: ${e instanceof Error ? e.message : String(e)}`;
    safeEmit({ type: "error", message: msg });
    finalText = finalText ? `${finalText}\n\n${msg}` : msg;
  }
  await addMessage("assistant", finalText.trim());
  safeEmit({ type: "done" });
}

export async function clearChat() {
  await db.delete(messages);
}

export async function listMemories() {
  return db.select().from(memories).orderBy(desc(memories.id));
}

export async function deleteMemory(id: number) {
  await db.delete(memories).where(eq(memories.id, id));
}
