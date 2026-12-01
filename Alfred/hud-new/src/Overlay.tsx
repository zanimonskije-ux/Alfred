import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import Avatar3D from "./components/Avatar3D";
import { useAlfred } from "./hooks/useAlfred";
import { useAvatarServer } from "./lib/avatarApi";
import { STATE_META } from "./lib/states";

/** Мост к Electron-оболочке (Alfred/overlay). В обычном браузере его нет. */
interface OverlayBridge {
  setIgnoreMouse(ignore: boolean): void;
  moveBy(dx: number, dy: number): void;
  menu(): void;
}
declare global {
  interface Window {
    alfredOverlay?: OverlayBridge;
  }
}

/**
 * Режим «Альфред на рабочем столе»: только прозрачное окно с моделью
 * и облачко с его репликой. Перетаскивается мышью, двойной клик — поклон,
 * правый клик — меню.
 */
export default function Overlay() {
  const { data, flash } = useAlfred({ demo: false });
  const { selected } = useAvatarServer(true);
  const meta = STATE_META[data.state];
  const bridge = typeof window !== "undefined" ? window.alfredOverlay : undefined;
  const drag = useRef<{ x: number; y: number } | null>(null);
  const hit = useRef(false);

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
      bridge?.setIgnoreMouse(!hit.current);
    };
    const ctx = (e: MouseEvent) => {
      e.preventDefault();
      if (hit.current) bridge?.menu();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("contextmenu", ctx);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("contextmenu", ctx);
    };
  }, [bridge]);

  const label =
    data.state === "thinking" ? "думаю…" : data.state === "listening" ? "слушаю…" : data.state === "error" ? "что-то пошло не так" : "";

  return (
    <div className="relative h-screen w-screen overflow-hidden select-none" style={{ "--c": meta.hex } as CSSProperties}>
      <Avatar3D status={data.state} flash={flash} overlay model={selected} onHit={bridge ? onHit : undefined} />
      {(bubble || label) && (
        <div className="pointer-events-none absolute inset-x-4 top-4 flex justify-center">
          <div
            className="overlay-bubble max-w-full rounded-2xl px-4 py-3 text-[13px] leading-snug text-sky-50"
            style={{ borderColor: meta.hex + "99", boxShadow: `0 0 22px ${meta.hex}33` }}
          >
            {data.state === "speaking" || (bubble && data.state === "idle") ? bubble : label}
          </div>
        </div>
      )}
    </div>
  );
}
