import { execFileSync } from "child_process";
import nodemailer from "nodemailer";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connectors } from "@/db/schema";

export type Provider = "telegram" | "vk" | "email" | "instagram";

export const PROVIDERS: Record<
  Provider,
  { label: string; hint: string; fields: { key: string; label: string; secret?: boolean; placeholder?: string }[] }
> = {
  telegram: {
    label: "Telegram",
    hint: "Создайте бота у @BotFather, вставьте токен. Chat ID — ваш id или id канала/группы (узнать можно у @userinfobot).",
    fields: [
      { key: "botToken", label: "Токен бота", secret: true, placeholder: "123456:ABC..." },
      { key: "chatId", label: "Chat ID по умолчанию", placeholder: "123456789" },
    ],
  },
  vk: {
    label: "ВКонтакте",
    hint: "Ключ доступа пользователя или сообщества с правами wall и messages. owner_id — id стены (для сообщества со знаком минус).",
    fields: [
      { key: "accessToken", label: "Access token", secret: true },
      { key: "ownerId", label: "owner_id стены по умолчанию", placeholder: "-12345678" },
    ],
  },
  email: {
    label: "Почта (SMTP)",
    hint: "Gmail: smtp.gmail.com, порт 465, пароль приложения. Яндекс: smtp.yandex.ru:465. Mail.ru: smtp.mail.ru:465. Любая другая почта — её SMTP.",
    fields: [
      { key: "host", label: "SMTP-сервер", placeholder: "smtp.gmail.com" },
      { key: "port", label: "Порт", placeholder: "465" },
      { key: "user", label: "Логин (адрес почты)", placeholder: "you@gmail.com" },
      { key: "pass", label: "Пароль приложения", secret: true },
    ],
  },
  instagram: {
    label: "Instagram",
    hint: "Нужен профессиональный аккаунт и Instagram Graph API: токен и id Instagram-аккаунта. Публикуются только фото по публичной ссылке.",
    fields: [
      { key: "accessToken", label: "Access token", secret: true },
      { key: "igUserId", label: "Instagram user id" },
    ],
  },
};

export async function getConnector(provider: Provider) {
  const [row] = await db.select().from(connectors).where(eq(connectors.provider, provider));
  return row;
}

async function cfg(provider: Provider) {
  const row = await getConnector(provider);
  if (!row || !row.enabled) throw new Error(`Коннектор «${PROVIDERS[provider].label}» не подключён`);
  return row.config;
}

function need(config: Record<string, string>, ...keys: string[]) {
  for (const k of keys) if (!config[k]) throw new Error(`Не заполнено поле «${k}»`);
}

async function json(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export async function telegramSend(p: { text: string; chatId?: string }) {
  const c = await cfg("telegram");
  need(c, "botToken");
  const chat = p.chatId || c.chatId;
  if (!chat) throw new Error("Не указан chat id");
  const raw = execFileSync("curl.exe", ["-s", "-X", "POST", `https://api.telegram.org/bot${c.botToken}/sendMessage`, "--ssl-no-revoke", "--data-urlencode", `chat_id=${chat}`, "--data-urlencode", `text=${p.text}`], { encoding: "utf8" });
  const data = JSON.parse(raw || "{}");
  if (!data.ok) throw new Error(`Telegram: ${data.description ?? res.status}`);
  return `Отправлено в Telegram (message_id ${data.result?.message_id})`;
}

export async function vkPost(p: { message: string; ownerId?: string }) {
  const c = await cfg("vk");
  need(c, "accessToken");
  const owner = p.ownerId || c.ownerId;
  const body = new URLSearchParams({
    message: p.message,
    access_token: c.accessToken,
    v: "5.199",
  });
  if (owner) body.set("owner_id", owner);
  const res = await fetch("https://api.vk.com/method/wall.post", { method: "POST", body });
  const data = await json(res);
  if (data.error) throw new Error(`VK: ${data.error.error_msg}`);
  return `Опубликовано во ВКонтакте (post_id ${data.response?.post_id})`;
}

export async function vkMessage(p: { userId: string; message: string }) {
  const c = await cfg("vk");
  need(c, "accessToken");
  const body = new URLSearchParams({
    user_id: p.userId,
    message: p.message,
    random_id: String(Math.floor(Math.random() * 2 ** 31)),
    access_token: c.accessToken,
    v: "5.199",
  });
  const res = await fetch("https://api.vk.com/method/messages.send", { method: "POST", body });
  const data = await json(res);
  if (data.error) throw new Error(`VK: ${data.error.error_msg}`);
  return `Сообщение отправлено во ВКонтакте (id ${data.response})`;
}

export async function emailSend(p: { to: string; subject: string; body: string }) {
  const c = await cfg("email");
  need(c, "host", "user", "pass");
  const port = Number(c.port || 465);
  const transport = nodemailer.createTransport({
    host: c.host,
    port,
    secure: port === 465,
    auth: { user: c.user, pass: c.pass },
  });
  const info = await transport.sendMail({ from: c.user, to: p.to, subject: p.subject, text: p.body });
  return `Письмо отправлено: ${info.messageId}`;
}

export async function instagramPost(p: { imageUrl: string; caption: string }) {
  const c = await cfg("instagram");
  need(c, "accessToken", "igUserId");
  const base = `https://graph.facebook.com/v21.0/${c.igUserId}`;
  const create = await json(
    await fetch(`${base}/media`, {
      method: "POST",
      body: new URLSearchParams({ image_url: p.imageUrl, caption: p.caption, access_token: c.accessToken }),
    }),
  );
  if (create.error) throw new Error(`Instagram: ${create.error.message}`);
  const publish = await json(
    await fetch(`${base}/media_publish`, {
      method: "POST",
      body: new URLSearchParams({ creation_id: create.id, access_token: c.accessToken }),
    }),
  );
  if (publish.error) throw new Error(`Instagram: ${publish.error.message}`);
  return `Опубликовано в Instagram (media id ${publish.id})`;
}

export async function runConnectorAction(kind: string, payload: Record<string, unknown>): Promise<string> {
  const s = (k: string) => String(payload[k] ?? "");
  switch (kind) {
    case "telegram_send":
      return telegramSend({ text: s("text"), chatId: s("chatId") || undefined });
    case "vk_post":
      return vkPost({ message: s("message"), ownerId: s("ownerId") || undefined });
    case "vk_message":
      return vkMessage({ userId: s("userId"), message: s("message") });
    case "email_send":
      return emailSend({ to: s("to"), subject: s("subject"), body: s("body") });
    case "instagram_post":
      return instagramPost({ imageUrl: s("imageUrl"), caption: s("caption") });
    default:
      throw new Error(`Неизвестное действие: ${kind}`);
  }
}
