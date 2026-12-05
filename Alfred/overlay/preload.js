const { contextBridge, ipcRenderer } = require("electron");

// Узкий мост для страницы оверлея (см. src/Overlay.tsx в hud-new)
contextBridge.exposeInMainWorld("alfredOverlay", {
  setIgnoreMouse: (ignore) => ipcRenderer.send("overlay:ignore", !!ignore),
  moveBy: (dx, dy) => ipcRenderer.send("overlay:move", Number(dx) || 0, Number(dy) || 0),
  drop: () => ipcRenderer.send("overlay:drop"),
  menu: () => ipcRenderer.send("overlay:menu"),
  setState: (status) => ipcRenderer.send("overlay:state", String(status || "idle")),
  scaleBy: (delta) => ipcRenderer.send("overlay:scale", Number(delta) || 0),
  setMini: (mini) => ipcRenderer.send("overlay:mini", !!mini),
  // main → страница: «иду / стою», направление и темп шага; режим/размер
  onWalk: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on("overlay:walk", h);
    return () => ipcRenderer.removeListener("overlay:walk", h);
  },
  onConfig: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on("overlay:config", h);
    return () => ipcRenderer.removeListener("overlay:config", h);
  },
});
