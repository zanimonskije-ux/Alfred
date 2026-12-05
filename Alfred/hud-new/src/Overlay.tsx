import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import Avatar3D from "./components/Avatar3D";
import type { WalkState } from "./lib/avatarCore";
import { useAlfred } from "./hooks/useAlfred";
import { useAvatarServer } from "./lib/avatarApi";
import { STATE_META } from "./lib/states";

/** Мост к Electron-оболочке (Alfred/overlay). В обычном браузере его нет. */
interface OverlayBridge {
  setIgnoreMouse(ignore: boolean): void;
  moveBy(dx: number, dy: number): void;
  drop(): void;
  menu(): void;
  setState(status: string): void;
  scaleBy(delta: number): void;
  setMini(mini: boolean): void;
  onWalk(cb: (w: { moving: boolean; dir: number; pace: number }) => void): () => void;
  onConfig(cb: (c: { mini: boolean; scale: number; roam: string }) => void): () => void;
}
declare global {
  interface Window {
    alfredOverlay?: OverlayBridge;
  }
}

/**
 * Режим «Альфред на рабочем столе»: только прозрачное окно с моделью
 * и облачко с его репликой. Перетаскивается мышью, двойной клик — поклон,
 * правый клик — меню (прогулки, размер, мини-режим), Ctrl+колесо — плавный размер.
 * Сам ходит по экрану (шагами управляет Electron, сюда приходит только «иду/стою»).
 */
export default function Overlay() {
  const { data, flash } = useAlfred({ demo: false });
  const { selected } = useAvatarServer(true);
  const meta = STATE_META[data.state];
  const bridge = typeof window !== "undefined" ? window.alfredOverlay : undefined;
  const drag = useRef<{ x: number; y: number } | null>(null);
  const hit = useRef(false);
  const walk = useRef<WalkState>({ moving: false, dir: 1, pace: 1 });
  const [cfg, setCfg] = useState({ mini: false, scale: 1 });

  useEffect(() => {
    if (!bridge) return;
    const offWalk = bridge.onWalk((w) => {
      walk.current = { moving: w.moving, dir: w.dir < 0 ? -1 : 1, pace: w.pace };
    });
    const offCfg = bridge.onConfig((c) => setCfg({ mini: c.mini, scale: c.scale }));
    return () => {
      offWalk();
      offCfg();
    };
  }, [bridge]);

  // главное окно узнаёт, чем занят Альфред: говорит/думает — останавливается и поворачивается к вам
  useEffect(() => {
    bridge?.setState(data.state);
    if (data.state !== "idle") walk.current = { ...walk.current, moving: false };
  }, [bridge, data.state]);

  // облачко с репликой — показываем, пока Альфред говорит, и ещё пару секунд после
  const [bubble, setBubble] = useState("");
  const hideT = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (data.state === "speaking" && data.text) {
      setBubble(data.text);
      clearTimeout(hideT.current);
    } else if (data.state === "idle") {
      clearTimeout(hideT.current);
      hideT.current = window.setTimeout(() => setBubble(""), 3500);
    }
    return () => clearTimeout(hideT.current);
  }, [data.state, data.text, data.textId]);

  const onHit = useCallback(
    (h: boolean) => {
      hit.current = h;
      if (!drag.current) bridge?.setIgnoreMouse(!h);
    },
    [bridge],
  );

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !hit.current) return;
      drag.current = { x: e.screenX, y: e.screenY };
    };
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      bridge?.moveBy(e.screenX - drag.current.x, e.screenY - drag.current.y);
      drag.current = { x: e.screenX, y: e.screenY };
    };
    const up = () => {
      if (!drag.current) return;
      drag.current = null;
      bridge?.drop();
      bridge?.setIgnoreMouse(!hit.current);
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !hit.current) return;
      e.preventDefault();
      bridge?.scaleBy(e.deltaY < 0 ? 0.05 : -0.05);
    };
    const dbl = () => {
      if (hit.current && cfg.mini) bridge?.setMini(false); // двойной клик по «иконке» — снова во весь рост
    };
    const ctx = (e: MouseEvent) => {
      e.preventDefault();
      if (hit.current) bridge?.menu();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("contextmenu", ctx);
    window.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("dblclick", dbl);
    return () => {
      window.removeEventListener("wheel", wheel);
      window.removeEventListener("dblclick", dbl);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("contextmenu", ctx);
    };
  }, [bridge, cfg.mini]);

  const label =
    data.state === "thinking" ? "думаю…" : data.state === "listening" ? "слушаю…" : data.state === "error" ? "что-то пошло не так" : "";

  return (
    <div className="relative h-screen w-screen overflow-hidden select-none" style={{ "--c": meta.hex } as CSSProperties}>
      <Avatar3D status={data.state} flash={flash} overlay model={selected} onHit={bridge ? onHit : undefined} walk={walk} bust={cfg.mini} />
      {!cfg.mini && (bubble || label) && (
        <div className="pointer-events-none absolute inset-x-4 top-4 flex justify-center">
          <div
            className="overlay-bubble max-w-full rounded-2xl px-4 py-3 leading-snug text-sky-50"
            style={{ borderColor: meta.hex + "99", boxShadow: `0 0 22px ${meta.hex}33`, fontSize: Math.max(10, Math.round(13 * Math.sqrt(cfg.scale))) }}
          >
            {data.state === "speaking" || (bubble && data.state === "idle") ? bubble : label}
          </div>
        </div>
      )}
    </div>
  );
}
