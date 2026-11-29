import type { AlfredStatus } from "./states";

let analyser: AnalyserNode | null = null;
let freq: Uint8Array<ArrayBuffer> | null = null;
let micActive = false;

export const isMicActive = () => micActive;

export async function startMic(): Promise<boolean> {
  if (micActive) return true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    src.connect(analyser);
    freq = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    micActive = true;
    return true;
  } catch {
    return false;
  }
}

/** Возвращает n полос спектра 0..1 для текущего состояния */
export function getBands(n: number, status: AlfredStatus, t: number): number[] {
  const out: number[] = new Array(n).fill(0.05);
  if (micActive && analyser && freq && status === "listening") {
    analyser.getByteFrequencyData(freq);
    for (let i = 0; i < n; i++) {
      const idx = Math.floor((i / n) * freq.length * 0.7);
      out[i] = Math.max(0.05, freq[idx] / 255);
    }
    return out;
  }
  for (let i = 0; i < n; i++) {
    const x = i / n;
    if (status === "speaking") {
      const env = 0.55 + 0.45 * Math.sin(t * 3.1) * Math.sin(t * 1.3 + 1);
      const v =
        Math.abs(Math.sin(t * 9 + i * 0.55)) * 0.6 +
        Math.abs(Math.sin(t * 5.3 - i * 0.9)) * 0.4;
      out[i] = 0.1 + v * env * (1 - Math.abs(x - 0.5) * 0.9);
    } else if (status === "listening") {
      out[i] = 0.08 + Math.abs(Math.sin(t * 2.2 + i * 0.7)) * 0.18 * (Math.sin(t * 0.7) * 0.5 + 0.6);
    } else if (status === "thinking") {
      const k = (t * 14) % n;
      out[i] = 0.06 + Math.max(0, 1 - Math.abs(i - k) / 3) * 0.55;
    } else if (status === "error") {
      out[i] = Math.random() * 0.8;
    } else {
      out[i] = 0.05 + Math.sin(t * 1.5 + i * 0.4) * 0.025 + 0.025;
    }
  }
  return out;
}

export function getLevel(status: AlfredStatus, t: number): number {
  const b = getBands(12, status, t);
  return b.reduce((a, v) => a + v, 0) / b.length;
}
