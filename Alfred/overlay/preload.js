const { contextBridge, ipcRenderer } = require("electron");

// Узкий мост для страницы оверлея (см. src/Overlay.tsx в hud-new)
contextBridge.exposeInMainWorld("alfredOverlay", {
  setIgnoreMouse: (ignore) => ipcRenderer.send("overlay:ignore", !!ignore),
  moveBy: (dx, dy) => ipcRenderer.send("overlay:move", Number(dx) || 0, Number(dy) || 0),
  menu: () => ipcRenderer.send("overlay:menu"),
});
