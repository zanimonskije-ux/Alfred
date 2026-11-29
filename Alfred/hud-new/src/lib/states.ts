export type AlfredStatus = "idle" | "listening" | "thinking" | "speaking" | "error";
export type ModuleId = "mic" | "brain" | "search" | "shell" | "memory";

export const STATE_META: Record<
  AlfredStatus,
  { label: string; hex: string; short: string; pulse: number }
> = {
  idle: { label: "ГОТОВ", short: "STANDBY", hex: "#00ff88", pulse: 1 },
  listening: { label: "СЛУШАЮ", short: "LISTENING", hex: "#b84dff", pulse: 1.2 },
  thinking: { label: "ДУМАЮ", short: "PROCESSING", hex: "#ffaa00", pulse: 2.6 },
  speaking: { label: "ГОВОРЮ", short: "TRANSMITTING", hex: "#00e5ff", pulse: 1.5 },
  error: { label: "ОШИБКА", short: "CRITICAL", hex: "#ff2a55", pulse: 3 },
};

export interface HudData {
  state: AlfredStatus;
  module: ModuleId;
  text: string;
  cpu: number;
  ram: number;
  gpu: number;
  pulse: number;
}

export interface LogLine {
  id: number;
  time: string;
  msg: string;
  state: AlfredStatus;
}
