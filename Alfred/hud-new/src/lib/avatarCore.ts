import type * as THREE from "three";
import type { AlfredStatus } from "./states";

/** Прогулка по рабочему столу (Electron сообщает, идёт ли окно, куда и каким темпом) */
export interface WalkState {
  moving: boolean;
  /** направление: -1 влево, 1 вправо */
  dir: -1 | 1;
  /** темп шага: 1 — обычный, 0.4 — медленный, 2.5 — быстрый */
  pace: number;
}

/** Данные, которые сцена передаёт «риг-контроллеру» аватара каждый кадр */
export interface AvatarCtx {
  t: number;
  dt: number;
  status: AlfredStatus;
  /** раскрытие рта 0..1 (липсинк) */
  mouth: number;
  /** положение курсора -1..1 (x вправо, y вниз) */
  mouse: { x: number; y: number };
  /** цвет текущего состояния */
  color: THREE.Color;
  /** ходьба (только режим рабочего стола) */
  walk?: WalkState;
}

export type AvatarGesture = "bow" | "nod";

export interface AvatarRig {
  root: THREE.Object3D;
  /** человекочитаемое имя модели */
  label: string;
  /** есть ли у модели липсинк / мимика */
  expressive: boolean;
  update(c: AvatarCtx): void;
  trigger(g: AvatarGesture): void;
  dispose(): void;
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Экспоненциальное сглаживание, не зависящее от FPS */
export const damp = (cur: number, target: number, lambda: number, dt: number) =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt));
