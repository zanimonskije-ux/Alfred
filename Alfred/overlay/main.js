// Альфред на рабочем столе: прозрачное безрамочное окно поверх всех окон.
// Страницу отдаёт alfred.py (http://127.0.0.1:8000/?overlay=1), поэтому модель,
// состояние (слушаю/думаю/говорю) и выбранный аватар синхронизированы с основным HUD.
const { app, BrowserWindow, screen, ipcMain, Menu, globalShortcut } = require("electron");
const path = require("path");

const URL = process.env.ALFRED_URL || "http://127.0.0.1:8000/?overlay=1";
const SIZES = { small: [300, 520], medium: [420, 720], large: [560, 960] };

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

function place(corner = "right") {
  const { workArea } = screen.getPrimaryDisplay();
  const [w, h] = win.getSize();
  const x = corner === "left" ? workArea.x + 12 : workArea.x + workArea.width - w - 12;
  win.setPosition(x, workArea.y + workArea.height - h + 12);
}

function create() {
  const [w, h] = SIZES.medium;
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
  load();
  win.on("closed", () => (win = null));
}

ipcMain.on("overlay:ignore", (_e, ignore) => {
  if (!win) return;
  if (ignore) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
});

ipcMain.on("overlay:move", (_e, dx, dy) => {
  if (!win) return;
  const [x, y] = win.getPosition();
  win.setPosition(Math.round(x + dx), Math.round(y + dy));
});

ipcMain.on("overlay:menu", () => {
  if (!win) return;
  const setSize = (k) => {
    win.setSize(...SIZES[k]);
    place("right");
  };
  Menu.buildFromTemplate([
    { label: "Размер: маленький", click: () => setSize("small") },
    { label: "Размер: средний", click: () => setSize("medium") },
    { label: "Размер: большой", click: () => setSize("large") },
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
});
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
