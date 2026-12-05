/**
 * Быстрые веб-инструменты Альфреда: поиск в интернете и чтение страниц.
 * Работают на сервере без API-ключей (DuckDuckGo HTML + обычный fetch).
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(s: string) {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Защита от SSRF: не даём модели ходить во внутреннюю сеть сервера. */
export function isSafeUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const h = u.hostname.toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h === "[::1]" ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^0\./.test(h)
  ) {
    return null;
  }
  return u;
}

export async function webSearch(query: string, limit = 6): Promise<string> {
  const q = query.trim().slice(0, 300);
  if (!q) return "Пустой поисковый запрос.";
  try {
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
      body: new URLSearchParams({ q, kl: "ru-ru" }),
      signal: AbortSignal.timeout(9000),
    });
    const html = await res.text();
    const out: string[] = [];
    const re =
      /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && out.length < limit) {
      let href = decodeEntities(m[1]);
      const uddg = href.match(/[?&]uddg=([^&]+)/);
      if (uddg) href = decodeURIComponent(uddg[1]);
      else if (href.startsWith("//")) href = "https:" + href;
      out.push(`${out.length + 1}. ${stripTags(m[2])}\n   ${href}\n   ${stripTags(m[3])}`);
    }
    if (!out.length) return "По запросу ничего не найдено (или поисковик временно недоступен).";
    return out.join("\n");
  } catch (e) {
    return `Поиск не удался: ${e instanceof Error ? e.message : String(e)}`;
  }
}

export async function fetchPageText(url: string, maxChars = 7000): Promise<string> {
  const u = isSafeUrl(url);
  if (!u) return "Ссылка недопустима (разрешены только публичные http/https адреса).";
  try {
    const res = await fetch(u, {
      headers: { "user-agent": UA, accept: "text/html,application/json,text/plain,*/*", "accept-language": "ru,en;q=0.8" },
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    const type = res.headers.get("content-type") ?? "";
    const raw = (await res.text()).slice(0, 600_000);
    let text: string;
    if (type.includes("html")) {
      const title = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
      const body = raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<(nav|footer|header|aside|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, "\n");
      text =
        (title ? `# ${stripTags(title)}\n` : "") +
        decodeEntities(body.replace(/<[^>]+>/g, " "))
          .replace(/[ \t]+/g, " ")
          .replace(/\n\s*\n+/g, "\n")
          .trim();
    } else {
      text = raw.trim();
    }
    if (!res.ok) return `HTTP ${res.status}: ${text.slice(0, 500)}`;
    return text.length > maxChars ? text.slice(0, maxChars) + "\n…[обрезано]" : text;
  } catch (e) {
    return `Не удалось загрузить страницу: ${e instanceof Error ? e.message : String(e)}`;
  }
}
