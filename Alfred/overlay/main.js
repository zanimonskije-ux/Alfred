// Альфред на рабочем столе: прозрачное безрамочное окно поверх всех окон.
// Страницу отдаёт alfred.py (http://127.0.0.1:8000/?overlay=1), поэтому модель,
// состояние (слушаю/думаю/говорю) и выбранный аватар синхронизированы с основным HUD.
//
// Новое:
//  • «Прогулки»: Альфред ходит по экрану сам — по низу (как по полу), по всему экрану или за курсором.
//    Режим, скорость и размер хранятся на сервере (alfred.py → overlay_settings.json), поэтому их можно менять
//    из HUD, голосом («Альфред, погуляй», «уменьшись», «стой») и из правого клика по самому Альфреду.
//  • Размер 25–160 % и «мини-режим» (только голова и плечи в маленьком окошке). Ctrl+колесо — плавный размер.
//  • Когда Альфред говорит, слушает или думает — он останавливается и поворачивается к вам.
const { app, BrowserWindow, screen, ipcMain, Menu, globalShortcut } = require("electron");
const path = require("path");

const URL = process.env.ALFRED_URL || "http://127.0.0.1:8000/?overlay=1";
const ORIGIN = new (global.URL)(URL).origin;
const BASE = { w: 420, h: 720 }; // размер окна при масштабе 100 %
const MINI = { w: 190, h: 210 };
const TICK_MS = 33; // ≈30 к/с для движения окна: плавно и почти не нагружает процессор

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let cfg = { roam: "off", scale: 1, mini: false, speed: 1, rev: -1 };
let uiStatus = "idle"; // состояние Альфреда, сообщает страница
let hovering = false; // курсор над моделью
let dragging = false;
let resumeAt = 0; // не гулять до этого момента (после речи/перетаскивания)
const walk = { x: 0, y: 0, vx: 0, vy: 0, target: null, pauseUntil: 0, dir: 1, sent: "" };

/* ───────────── размер и положение ───────────── */
function sizeFor(c) {
  if (c.mini) {
    const k = Math.min(1.3, Math.max(0.7, c.scale));
    return [Math.round(MINI.w * k), Math.round(MINI.h * k)];
  }
  return [Math.round(BASE.w * c.scale), Math.round(BASE.h * c.scale)];
}

function workArea() {
  const b = win.getBounds();
  return screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }).workArea;
}

const groundY = (wa, h) => wa.y + wa.height - h + Math.round(h * 0.017); // «ступни» чуть касаются панели задач

function place(corner = "right") {
  const wa = screen.getPrimaryDisplay().workArea;
  const [w, h] = win.getSize();
  const x = corner === "left" ? wa.x + 12 : wa.x + wa.width - w - 12;
  win.setPosition(x, groundY(wa, h));
}

function applySize(keepFeet = true) {
  if (!win) return;
  const [w, h] = sizeFor(cfg);
  const b = win.getBounds();
  if (b.width === w && b.height === h) return;
  // меняем размер вокруг «ног»: низ и центр окна остаются на месте
  const x = keepFeet ? Math.round(b.x + (b.width - w) / 2) : b.x;
  const y = keepFeet ? Math.round(b.y + b.height - h) : b.y;
  win.setBounds({ x, y, width: w, height: h });
}

function pushConfig() {
  if (win && !win.isDestroyed()) win.webContents.send("overlay:config", { mini: cfg.mini, scale: cfg.scale, roam: cfg.roam });
}

/* ───────────── настройки (источник правды — сервер) ───────────── */
function applyConfig(next) {
  const prev = cfg;
  cfg = { ...cfg, ...next };
  if (cfg.scale !== prev.scale || cfg.mini !== prev.mini) applySize();
  if (cfg.roam !== prev.roam) {
    walk.target = null;
    walk.pauseUntil = Date.now() + 600;
  }
  pushConfig();
}

async function pollSettings() {
  try {
    const r = await fetch(ORIGIN + "/api/overlay/settings", { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    if (j && j.rev !== cfg.rev) applyConfig({ roam: j.roam, scale: j.scale, mini: j.mini, speed: j.speed, rev: j.rev });
  } catch {
    /* alfred.py ещё запускается — попробуем позже */
  }
}

async function saveSettings(patch) {
  applyConfig(patch); // применяем сразу, не дожидаясь сервера
  try {
    const r = await fetch(ORIGIN + "/api/overlay/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      signal: AbortSignal.timeout(2500),
    });
    const j = await r.json();
    if (j && typeof j.rev === "number") cfg.rev = j.rev;
  } catch {
    /* офлайн: настройка действует до перезапуска */
  }
}

/* ───────────── прогулки ───────────── */
function sendWalk(moving, dir, pace) {
  const key = `${moving ? 1 : 0}|${dir}|${pace.toFixed(2)}`;
  if (key === walk.sent || !win || win.isDestroyed()) return;
  walk.sent = key;
  win.webContents.send("overlay:walk", { moving, dir, pace });
}

function pickTarget(wa, w, h) {
  // окно прозрачное по краям, поэтому позволяем ему слегка «выходить» за экран: тело доходит до самой кромки
  const minX = wa.x - Math.round(w * 0.22);
  const maxX = wa.x + wa.width - Math.round(w * 0.78);
  const gy = groundY(wa, h);
  const topY = wa.y - Math.round(h * 0.05);
  let tx = minX + Math.random() * (maxX - minX);
  // не топчемся на месте: цель минимум в 220 px от текущей точки
  for (let i = 0; i < 6 && Math.abs(tx - walk.x) < 220; i++) tx = minX + Math.random() * (maxX - minX);
  const ty = cfg.roam === "free" ? topY + Math.random() * (gy - topY) : gy;
  return { x: Math.round(tx), y: Math.round(ty) };
}

function tick(dt) {
  if (!win || win.isDestroyed()) return;
  const now = Date.now();
  const busy = uiStatus !== "idle" || hovering || dragging || now < resumeAt;
  if (cfg.roam === "off" || busy) {
    walk.vx *= 0.7;
    walk.vy *= 0.7;
    sendWalk(false, walk.dir, 0);
    return;
  }
  const [w, h] = win.getSize();
  const wa = workArea();
  const [px, py] = win.getPosition();
  walk.x = px;
  walk.y = py;
  const gy = groundY(wa, h);
  const pace = cfg.speed;
  const maxV = 95 * pace * Math.sqrt(cfg.scale) * (cfg.mini ? 1.3 : 1); // px/с; мелкому Альфреду шаги короче

  let tgt = walk.target;
  if (cfg.roam === "follow") {
    const c = screen.getCursorScreenPoint();
    tgt = { x: Math.round(c.x - w / 2), y: cfg.mini ? Math.round(c.y - h * 0.85) : gy };
    const near = Math.abs(tgt.x - px) < Math.max(70, w * 0.35) && Math.abs(tgt.y - py) < 90;
    if (near) tgt = null;
    if (!tgt) {
      walk.vx *= 0.7;
      walk.vy *= 0.7;
      sendWalk(false, walk.dir, 0);
      return;
    }
  } else {
    if (now < walk.pauseUntil) {
      walk.vx *= 0.7;
      walk.vy *= 0.7;
      sendWalk(false, walk.dir, 0);
      return;
    }
    if (!tgt) tgt = walk.target = pickTarget(wa, w, h);
    if (cfg.roam === "floor") tgt.y = gy;
  }

  const dx = tgt.x - px;
  const dy = tgt.y - py;
  const dist = Math.hypot(dx, dy);
  if (dist < 6) {
    walk.target = null;
    walk.pauseUntil = now + 2500 + Math.random() * 6500; // постоял, осмотрелся — пошёл дальше
    sendWalk(false, walk.dir, 0);
    return;
  }
  // плавный разгон и торможение у цели
  const want = Math.min(maxV, dist * 2.2 + 12);
  const wvx = (dx / dist) * want;
  const wvy = (dy / dist) * want * 0.6;
  const k = 1 - Math.exp(-4 * dt);
  walk.vx += (wvx - walk.vx) * k;
  walk.vy += (wvy - walk.vy) * k;
  if (Math.abs(dx) > 14) walk.dir = dx > 0 ? 1 : -1;
  win.setPosition(Math.round(px + walk.vx * dt), Math.round(py + walk.vy * dt));
  sendWalk(true, walk.dir, Math.max(0.35, Math.min(2.5, Math.hypot(walk.vx, walk.vy) / (95 * Math.sqrt(cfg.scale)))));
}

/* ───────────── окно ───────────── */
function create() {
  const [w, h] = sizeFor(cfg);
  win = new BrowserWindow({
    width: w,
    height: h,
    transparent: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false, // клик по Альфреду не уводит фокус из вашей игры/редактора
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true);
  win.setIgnoreMouseEvents(true, { forward: true }); // сквозные клики, пока курсор не над моделью
  place("right");

  const load = () => win && win.loadURL(URL).catch(() => {});
  win.webContents.on("did-fail-load", () => setTimeout(load, 2000)); // alfred.py ещё запускается
  win.webContents.on("did-finish-load", pushConfig);
  load();
  win.on("closed", () => (win = null));
}

ipcMain.on("overlay:ignore", (_e, ignore) => {
  if (!win) return;
  hovering = !ignore;
  if (ignore) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
});

ipcMain.on("overlay:move", (_e, dx, dy) => {
  if (!win) return;
  dragging = true;
  resumeAt = Date.now() + 4000; // схватили и перенесли — не уходим из-под руки сразу
  const [x, y] = win.getPosition();
  win.setPosition(Math.round(x + dx), Math.round(y + dy));
});
ipcMain.on("overlay:drop", () => {
  dragging = false;
  walk.target = null;
  resumeAt = Date.now() + 4000;
});

// страница сообщает, что делает Альфред: пока говорит/слушает/думает — стоит и смотрит на вас
ipcMain.on("overlay:state", (_e, status) => {
  uiStatus = String(status || "idle");
  if (uiStatus === "idle") resumeAt = Math.max(resumeAt, Date.now() + 1800);
});
ipcMain.on("overlay:scale", (_e, delta) => {
  const s = Math.min(1.6, Math.max(0.25, Math.round((cfg.scale + Number(delta || 0)) * 100) / 100));
  void saveSettings({ scale: s });
});
ipcMain.on("overlay:mini", (_e, mini) => void saveSettings({ mini: !!mini }));

ipcMain.on("overlay:menu", () => {
  if (!win) return;
  const roam = (mode, label) => ({ label, type: "radio", checked: cfg.roam === mode, click: () => saveSettings({ roam: mode }) });
  const size = (s) => ({
    label: `${Math.round(s * 100)} %`,
    type: "radio",
    checked: !cfg.mini && Math.abs(cfg.scale - s) < 0.03,
    click: () => saveSettings({ scale: s, mini: false }),
  });
  const speed = (v, label) => ({ label, type: "radio", checked: Math.abs(cfg.speed - v) < 0.05, click: () => saveSettings({ speed: v }) });
  Menu.buildFromTemplate([
    {
      label: "Прогулки",
      submenu: [
        roam("off", "Стоять на месте"),
        roam("floor", "Гулять по низу экрана"),
        roam("free", "Гулять по всему экрану"),
        roam("follow", "Ходить за курсором"),
        { type: "separator" },
        speed(0.6, "Шаг: медленный"),
        speed(1, "Шаг: обычный"),
        speed(1.7, "Шаг: быстрый"),
      ],
    },
    {
      label: "Размер",
      submenu: [size(0.3), size(0.5), size(0.75), size(1), size(1.3), size(1.6), { type: "separator" }, { label: "Ctrl + колесо — плавно", enabled: false }],
    },
    { label: "Мини-режим (голова и плечи)", type: "checkbox", checked: cfg.mini, click: (i) => saveSettings({ mini: i.checked }) },
    { type: "separator" },
    { label: "В левый нижний угол", click: () => place("left") },
    { label: "В правый нижний угол", click: () => place("right") },
    { type: "separator" },
    { label: "Перезагрузить", click: () => win.reload() },
    { label: "Убрать Альфреда с рабочего стола (Ctrl+Alt+Q)", click: () => app.quit() },
  ]).popup({ window: win });
});

app.whenReady().then(() => {
  create();
  globalShortcut.register("Control+Alt+Q", () => app.quit());
  pollSettings();
  setInterval(pollSettings, 2500);
  let last = Date.now();
  setInterval(() => {
    const n = Date.now();
    const dt = Math.min(0.1, (n - last) / 1000);
    last = n;
    tick(dt);
  }, TICK_MS);
});
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
