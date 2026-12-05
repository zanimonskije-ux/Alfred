#!/usr/bin/env node
/**
 * Alfred local agent — запускается на вашем ноутбуке.
 * Нужен Node.js 18+. Зависимостей нет.
 *
 *   node alfred-agent.mjs --url https://ВАШ-САЙТ --token alf_xxx [--confirm]
 *
 * или через переменные окружения ALFRED_URL / ALFRED_TOKEN.
 *
 * Агент сам ничего не решает: он опрашивает сервер, выполняет подтверждённые вами
 * задачи (команды, снимки экрана, ввод текста, файлы) и отправляет результат.
 * Ctrl+C — полная остановка. --confirm — дополнительно спрашивать разрешение в
 * этом терминале перед опасными действиями.
 */
import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const URL_BASE = (arg("url") || process.env.ALFRED_URL || "").replace(/\/$/, "");
const TOKEN = arg("token") || process.env.ALFRED_TOKEN || "";
const CONFIRM = args.includes("--confirm");
const POLL_MS = 500; // быстрый опрос — Альфред получает результаты команд почти мгновенно
const WATCH_MS = 3000;

if (!URL_BASE || !TOKEN) {
  console.error("Укажите --url и --token (их показывает панель Альфреда в разделе «Ноутбук»).");
  process.exit(1);
}

const platform = process.platform;
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

async function api(route, body) {
  const res = await fetch(`${URL_BASE}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body ?? {}),
  });
  if (res.status === 401) {
    console.error("Токен отклонён сервером (устройство удалено?). Останавливаюсь.");
    process.exit(2);
  }
  return res.json();
}

function run(cmd, cmdArgs, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, cmdArgs, { timeout: 30000, maxBuffer: 20 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr?.toString().trim() || err.message));
      else resolve(stdout.toString());
    });
  });
}

// ---------- screenshot ----------
async function screenshot() {
  const file = path.join(os.tmpdir(), `alfred-${Date.now()}.jpg`);
  try {
    if (platform === "darwin") {
      await run("screencapture", ["-x", "-t", "jpg", file]);
      await run("sips", ["-Z", "1600", file]).catch(() => {});
    } else if (platform === "win32") {
      const ps = [
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
        "$b=[System.Windows.Forms.SystemInformation]::VirtualScreen",
        "$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height",
        "$g=[System.Drawing.Graphics]::FromImage($bmp)",
        "$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size)",
        "$w=[Math]::Min(1600,$b.Width);$h=[int]($b.Height*$w/$b.Width)",
        "$s=New-Object System.Drawing.Bitmap $bmp,$w,$h",
        "$s.Save($env:ALF_OUT,[System.Drawing.Imaging.ImageFormat]::Jpeg)",
      ].join(";");
      await run("powershell", ["-NoProfile", "-Command", ps], { env: { ...process.env, ALF_OUT: file } });
    } else {
      const tools = [
        ["grim", ["-t", "jpeg", file]],
        ["gnome-screenshot", ["-f", file]],
        ["spectacle", ["-b", "-n", "-o", file]],
        ["scrot", ["-o", file]],
        ["maim", [file]],
        ["import", ["-window", "root", file]],
      ];
      let ok = false;
      for (const [cmd, a] of tools) {
        try {
          await run(cmd, a);
          ok = true;
          break;
        } catch {
          /* try next tool */
        }
      }
      if (!ok) throw new Error("Не найдена утилита для снимков экрана (установите grim, gnome-screenshot, scrot или imagemagick)");
    }
    const buf = await fs.readFile(file);
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    return `data:${isJpeg ? "image/jpeg" : "image/png"};base64,${buf.toString("base64")}`;
  } finally {
    fs.unlink(file).catch(() => {});
  }
}

// ---------- actions ----------
async function typeText(text) {
  if (platform === "darwin") {
    await run("osascript", ["-e", "on run argv", "-e", 'tell application "System Events" to keystroke (item 1 of argv)', "-e", "end run", "--", text]);
  } else if (platform === "win32") {
    const ps = "Set-Clipboard -Value $env:ALF_TEXT; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')";
    await run("powershell", ["-NoProfile", "-Command", ps], { env: { ...process.env, ALF_TEXT: text } });
  } else {
    await run("xdotool", ["type", "--delay", "20", "--", text]);
  }
  return `Напечатано ${text.length} симв.`;
}

async function notify(message) {
  if (platform === "darwin") {
    await run("osascript", ["-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Альфред"', "-e", "end run", "--", message]);
  } else if (platform === "win32") {
    await run("msg", ["*", message]).catch(() => {});
  } else {
    await run("notify-send", ["Альфред", message]);
  }
  return "Уведомление показано";
}

function openUrl(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error("Разрешены только http(s) ссылки");
  const [cmd, a] =
    platform === "darwin" ? ["open", [url]] : platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  spawn(cmd, a, { detached: true, stdio: "ignore" }).unref();
  return `Открыто: ${url}`;
}

function shell(command, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, cwd: cwd || os.homedir(), timeout: 60000 });
    let out = "";
    const take = (d) => {
      out += d.toString();
      if (out.length > 50000) out = out.slice(-50000);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (e) => resolve({ ok: false, result: e.message }));
    child.on("close", (code) => resolve({ ok: code === 0, result: `${out.trim() || "(нет вывода)"}\n[код выхода: ${code}]` }));
  });
}

const RISKY = new Set(["shell", "write_file", "type_text"]);

async function localConfirm(task) {
  if (!CONFIRM || !RISKY.has(task.kind)) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\n⚠ Альфред хочет выполнить ${task.kind}:\n${JSON.stringify(task.payload, null, 2)}\nРазрешить? [y/N] `);
  rl.close();
  return answer.trim().toLowerCase() === "y";
}

async function execute(task) {
  const p = task.payload || {};
  switch (task.kind) {
    case "alfred_skill": {
      const r = await fetch(process.env.ALFRED_CORE_URL || "http://127.0.0.1:8000/api/external_command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: String(p.command || ""), speak_reply: p.speak !== false })
      });
      const data = await r.json();
      return { ok: Boolean(data.ok), result: data.reply || "Выполнено Альфредом" };
    }
    case "screenshot":
      return { ok: true, result: "Снимок экрана сделан", image: await screenshot() };
    case "shell":
      return shell(String(p.command || ""), p.cwd ? String(p.cwd) : undefined);
    case "open_url":
      return { ok: true, result: openUrl(String(p.url || "")) };
    case "read_file": {
      const buf = await fs.readFile(String(p.path));
      return { ok: true, result: buf.subarray(0, 100_000).toString("utf8") };
    }
    case "write_file": {
      const target = String(p.path);
      await fs.mkdir(path.dirname(path.resolve(target)), { recursive: true });
      await fs.writeFile(target, String(p.content ?? ""), "utf8");
      return { ok: true, result: `Записано ${String(p.content ?? "").length} симв. в ${target}` };
    }
    case "type_text":
      return { ok: true, result: await typeText(String(p.text || "")) };
    case "notify":
      return { ok: true, result: await notify(String(p.message || "")) };
    default:
      return { ok: false, result: `Агент не умеет: ${task.kind}` };
  }
}

// ---------- loops ----------
let watching = false;
let watchBusy = false;

setInterval(async () => {
  if (!watching || watchBusy) return;
  watchBusy = true;
  try {
    await api("/api/agent/screen", { image: await screenshot() });
  } catch (e) {
    log("watch:", e.message);
  } finally {
    watchBusy = false;
  }
}, WATCH_MS);

async function main() {
  log(`Альфред-агент запущен (${platform}, ${os.hostname()}) → ${URL_BASE}`);
  if (CONFIRM) log("Режим --confirm: опасные действия требуют подтверждения здесь.");
  let wasPaused = false;
  for (;;) {
    try {
      const r = await api("/api/agent/poll", { platform, hostname: os.hostname() });
      if (r.paused !== wasPaused) {
        log(r.paused ? "⏸ Аварийная остановка — жду." : "▶ Продолжаю работу.");
        wasPaused = !!r.paused;
      }
      if (watching !== !!r.watch) log(r.watch ? "👁 Слежение за экраном включено" : "Слежение за экраном выключено");
      watching = !!r.watch;

      if (r.task) {
        log(`Задача #${r.task.id}: ${r.task.kind}`);
        let out;
        try {
          out = (await localConfirm(r.task)) ? await execute(r.task) : { ok: false, result: "Отклонено на ноутбуке" };
        } catch (e) {
          out = { ok: false, result: e.message };
        }
        await api("/api/agent/result", { id: r.task.id, ...out });
        log(out.ok ? "  ✓ готово" : `  ✗ ${out.result}`);
        continue; // сразу следующая задача
      }
    } catch (e) {
      log("Нет связи с сервером:", e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main();
