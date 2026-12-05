import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Mic, MicOff, Wifi, WifiOff, Radio, Brain, Footprints } from "lucide-react";
import Core3D from "./components/Core3D";
import Avatar3D, { type AvatarInfo, type AvatarModelRef } from "./components/Avatar3D";
import AvatarPanel, { type ViewMode } from "./components/AvatarPanel";
import DeskPanel from "./components/DeskPanel";
import LearningPanel from "./components/LearningPanel";
import { prettify, useAvatarServer } from "./lib/avatarApi";
import { MatrixRain, Radar, Spectrum } from "./components/Canvas2D";
import { BootScreen, CircleHud, Clock, LogFeed, ModuleRail, Panel, Terminal } from "./components/Hud";
import { useAlfred } from "./hooks/useAlfred";
import { STATE_META, type AlfredStatus } from "./lib/states";
import { startMic } from "./lib/audio";

const TESTS: { s: AlfredStatus; label: string }[] = [
  { s: "listening", label: "ТЕСТ: СЛУШАЮ" },
  { s: "thinking", label: "ТЕСТ: ДУМАЕТ" },
  { s: "speaking", label: "ТЕСТ: ОТВЕТ" },
  { s: "error", label: "ТЕСТ: ОШИБКА" },
];

export default function App() {
  const { data, logs, logWords, mode, flash, ask, testState } = useAlfred();
  const [booted, setBooted] = useState(false);
  const [mic, setMic] = useState(false);
  const [side, setSide] = useState<"desk" | "learn" | null>(null);
  const meta = STATE_META[data.state];

  // ── визуальная модель Альфреда
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem("alfred.view") === "core" ? "core" : "avatar"));
  const server = useAvatarServer();
  const [local, setLocal] = useState<{ url: string; label: string } | null>(null);
  const [info, setInfo] = useState<AvatarInfo | null>(null);
  const model: AvatarModelRef | null = local ?? server.selected;
  const changeView = (v: ViewMode) => {
    setView(v);
    localStorage.setItem("alfred.view", v);
  };
  const pickServer = (name: string) => {
    setLocal(null);
    void server.select(name);
  };
  const pickFile = (f: File) => {
    setLocal((old) => {
      if (old) URL.revokeObjectURL(old.url);
      return { url: URL.createObjectURL(f), label: prettify(f.name) };
    });
  };
  const localLabel = local?.label ?? null;
  const infoMemo = useMemo(() => info, [info]);
  useEffect(() => () => { if (local) URL.revokeObjectURL(local.url); }, [local]);

  const onBoot = useCallback(() => setBooted(true), []);

  const toggleMic = async () => {
    const ok = await startMic();
    setMic(ok);
  };

  return (
    <div
      className={`hud-root relative h-screen w-screen overflow-hidden bg-[#030712] text-sky-100 ${data.state === "error" ? "is-error" : ""}`}
      style={{ "--c": meta.hex } as CSSProperties}
    >
      <MatrixRain words={logWords} status={data.state} />
      {view === "core" ? (
        <div className="absolute inset-0 z-[1] mix-blend-screen">
          <Core3D status={data.state} pulse={data.pulse} flash={flash} />
        </div>
      ) : (
        <div className="absolute inset-0 z-[1]">
          <Avatar3D status={data.state} flash={flash} model={model} onInfo={setInfo} />
        </div>
      )}
      <CircleHud />

      <div className="hud-layer pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-4 md:p-6">
        {/* ── верх ── */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="title-bar">
              <h1 className="glitch text-lg tracking-[0.35em] text-cyan-300 md:text-xl" data-text="ALFRED // MK-VII">
                ALFRED // MK-VII
              </h1>
              <div className="badge mt-2">
                ● {meta.label}
              </div>
            </div>
            <div className="hidden md:block">
              <Clock />
            </div>
          </div>

          <div className="hidden flex-col items-center pt-1 md:flex">
            <div className="text-[10px] tracking-[0.6em] text-sky-300/50">CORE STATE</div>
            <div className="state-word mt-1 text-2xl font-light tracking-[0.45em]" style={{ color: "var(--c)" }}>
              {meta.short}
            </div>
            <div className="mt-1 flex items-center gap-2 text-[10px] tracking-[0.3em] text-sky-300/60">
              <Radio size={11} className="blink" />
              PULSE ×{data.pulse.toFixed(1)}
            </div>
          </div>

          <Panel className="p-3 text-center">
            <Radar cpu={data.cpu} ram={data.ram} gpu={data.gpu} status={data.state} />
            <div className="mt-1 flex justify-between gap-3 text-[10px] tracking-wider tabular-nums">
              <span style={{ color: "#00e5ff" }}>GPU {data.gpu}%</span>
              <span style={{ color: "#b84dff" }}>RAM {data.ram}%</span>
              <span style={{ color: "#00ff88" }}>CPU {data.cpu}%</span>
            </div>
          </Panel>
        </div>

        {/* ── середина ── */}
        <div className="flex flex-1 items-center justify-between">
          <ModuleRail active={data.module} />

          <div className="pointer-events-auto hidden max-h-full flex-col items-end gap-3 overflow-y-auto overflow-x-hidden py-1 pr-1 md:flex">
            <Panel className="flex items-center gap-2 px-3 py-2 text-[10px] tracking-[0.3em]">
              {mode === "live" ? <Wifi size={13} className="text-emerald-400" /> : <WifiOff size={13} className="text-amber-400" />}
              <span className={mode === "live" ? "text-emerald-400" : "text-amber-300"}>
                {mode === "live" ? "LIVE · WS /ws" : mode === "demo" ? "DEMO MODE" : "CONNECTING…"}
              </span>
            </Panel>
            <AvatarPanel
              view={view}
              onView={changeView}
              models={server.models}
              selectedName={server.selectedName}
              localLabel={localLabel}
              onSelect={pickServer}
              onFile={pickFile}
              info={infoMemo}
              live={mode === "live"}
            />
            <button className={`hud-btn ${side === "desk" ? "!bg-white/15 !text-white" : ""}`} onClick={() => setSide(side === "desk" ? null : "desk")}>
              <Footprints size={14} />
              РАБОЧИЙ СТОЛ · ПРОГУЛКИ
            </button>
            <button className={`hud-btn ${side === "learn" ? "!bg-white/15 !text-white" : ""}`} onClick={() => setSide(side === "learn" ? null : "learn")}>
              <Brain size={14} />
              САМООБУЧЕНИЕ
            </button>
            <button className="hud-btn" onClick={toggleMic}>
              {mic ? <Mic size={14} /> : <MicOff size={14} />}
              СПЕКТР МИКРОФОНА
            </button>
            {TESTS.map((t) => (
              <button key={t.s} className="hud-btn" onClick={() => testState(t.s)} style={{ borderColor: STATE_META[t.s].hex + "88" }}>
                {t.label}
              </button>
            ))}
            <LogFeed logs={logs} />
          </div>
        </div>

        {side && (
          <div className="pointer-events-auto absolute left-24 top-1/2 z-30 hidden -translate-y-1/2 md:block">
            {side === "desk" ? <DeskPanel /> : <LearningPanel />}
          </div>
        )}

        {/* ── низ ── */}
        <div className="flex flex-col items-center gap-3">
          <Spectrum status={data.state} />
          <Terminal text={data.text} textId={data.textId} status={data.state} onSend={ask} />
        </div>
      </div>

      <div className="scanlines pointer-events-none absolute inset-0 z-20" />
      <div className="vignette pointer-events-none absolute inset-0 z-20" />
      <div className="err-flash pointer-events-none absolute inset-0 z-20" />

      {!booted && <BootScreen onDone={onBoot} />}
    </div>
  );
}
