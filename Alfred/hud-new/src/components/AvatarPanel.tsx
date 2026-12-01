import { useRef, useState } from "react";
import { Box, Monitor, Upload, User, Orbit } from "lucide-react";
import { Panel } from "./Hud";
import type { AvatarInfo } from "./Avatar3D";
import type { ModelEntry } from "../lib/avatarApi";
import { prettify } from "../lib/avatarApi";

export type ViewMode = "avatar" | "core";

interface Props {
  view: ViewMode;
  onView: (v: ViewMode) => void;
  models: ModelEntry[];
  /** имя выбранной серверной модели ("" — встроенный Альфред) */
  selectedName: string;
  /** локально загруженный файл (на время сессии) */
  localLabel: string | null;
  onSelect: (name: string) => void;
  onFile: (file: File) => void;
  info: AvatarInfo | null;
  live: boolean;
}

export default function AvatarPanel({ view, onView, models, selectedName, localLabel, onSelect, onFile, info, live }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState("");

  const launchOverlay = async () => {
    setMsg("Запускаю…");
    try {
      const r = await fetch("/api/overlay", { method: "POST" });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setMsg(j.ok ? "Альфред вышел на рабочий стол" : (j.error ?? "Не удалось запустить"));
    } catch {
      setMsg("Нужен запущенный alfred.py");
    }
    setTimeout(() => setMsg(""), 4500);
  };

  const chip = (active: boolean) =>
    `chip w-full text-left truncate ${active ? "!border-[var(--c)] !text-white bg-white/10" : ""}`;

  return (
    <Panel className="w-[236px] p-3 text-[10px] tracking-[0.18em]">
      <div className="mb-2 flex items-center justify-between text-sky-300/60">
        <span>ОБЛИК</span>
        <span className="tracking-[0.1em] text-sky-300/40">VRM · GLB</span>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button className={`hud-btn !justify-center !px-2 !py-1.5 ${view === "avatar" ? "!bg-white/15 !text-white" : ""}`} onClick={() => onView("avatar")}>
          <User size={12} /> АЛЬФРЕД
        </button>
        <button className={`hud-btn !justify-center !px-2 !py-1.5 ${view === "core" ? "!bg-white/15 !text-white" : ""}`} onClick={() => onView("core")}>
          <Orbit size={12} /> ЯДРО
        </button>
      </div>

      {view === "avatar" && (
        <>
          <div className="mt-3 flex max-h-[116px] flex-col gap-1.5 overflow-y-auto pr-0.5">
            <button className={chip(!selectedName && !localLabel)} onClick={() => onSelect("")}>
              ◆ Альфред · встроенный
            </button>
            {localLabel && (
              <button className={chip(true)} title={localLabel}>
                ▸ {localLabel} · файл
              </button>
            )}
            {models.map((m) => (
              <button key={m.name} className={chip(selectedName === m.name && !localLabel)} onClick={() => onSelect(m.name)} title={m.name}>
                ▸ {prettify(m.name)}
              </button>
            ))}
          </div>

          <button className="hud-btn mt-2 w-full !justify-center !py-1.5" onClick={() => input.current?.click()}>
            <Upload size={12} /> ЗАГРУЗИТЬ МОДЕЛЬ
          </button>
          <input
            ref={input}
            type="file"
            accept=".vrm,.glb,.gltf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.target.value = "";
            }}
          />

          <div className="mt-2 flex items-center gap-1.5 text-[10px] leading-4 tracking-[0.08em] text-sky-200/70">
            <Box size={11} className="shrink-0" />
            <span className="truncate">{info?.loading ? "Загрузка модели…" : (info?.label ?? "—")}</span>
          </div>
          {info?.error && <div className="mt-1 text-[10px] leading-4 tracking-normal text-rose-300">{info.error}</div>}
          {info && !info.loading && !info.expressive && (
            <div className="mt-1 text-[10px] leading-4 tracking-normal text-amber-300/80">GLB без костей VRM: без мимики и жестов.</div>
          )}
        </>
      )}

      <button
        className="hud-btn mt-3 w-full !justify-center !py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
        disabled={!live}
        onClick={launchOverlay}
        title={live ? "Прозрачное окно с Альфредом поверх рабочего стола" : "Доступно при запущенном alfred.py"}
      >
        <Monitor size={12} /> НА РАБОЧИЙ СТОЛ
      </button>
      {msg && <div className="mt-1.5 text-center text-[10px] tracking-normal text-emerald-300">{msg}</div>}
      <div className="mt-2 text-center text-[9px] tracking-[0.12em] text-sky-300/35">2× КЛИК — ПОКЛОН</div>
    </Panel>
  );
}
