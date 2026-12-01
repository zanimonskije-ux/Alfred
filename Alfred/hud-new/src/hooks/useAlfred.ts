import { useCallback, useEffect, useRef, useState } from "react";
import { STATE_META, type AlfredStatus, type HudData, type LogLine, type ModuleId } from "../lib/states";

export type LinkMode = "connecting" | "live" | "demo";
export type FullData = HudData & { textId: number };

interface Step {
  state: AlfredStatus;
  module: ModuleId;
  text?: string;
  log: string;
  ms: number;
}

const initial: FullData = {
  state: "idle",
  module: "mic",
  text: "3D-ядро JARVIS загружено на GTX 1650 Ti. Ожидаю команду, сэр.",
  cpu: 12,
  ram: 45,
  gpu: 10,
  pulse: 1,
  textId: 1,
};

const ambient: Step[][] = [
  [
    { state: "listening", module: "mic", text: "› Альфред, что с погодой на завтра?", log: "VOICE_IN", ms: 1800 },
    { state: "thinking", module: "brain", log: "OLLAMA_INFER", ms: 1500 },
    { state: "thinking", module: "search", log: "WEB_SEARCH", ms: 1400 },
    {
      state: "speaking",
      module: "mic",
      text: "Завтра в Москве +14, облачно с прояснениями. Зонт можно оставить дома, сэр.",
      log: "TTS_SILERO",
      ms: 4800,
    },
  ],
  [
    { state: "listening", module: "mic", text: "› Запомни: встреча с инвесторами в пятницу в 15:00", log: "VOICE_IN", ms: 2000 },
    { state: "thinking", module: "brain", log: "PARSE_INTENT", ms: 1200 },
    { state: "thinking", module: "memory", log: "MEM_WRITE", ms: 1200 },
    { state: "speaking", module: "mic", text: "Записал. Напомню в пятницу за час до встречи, сэр.", log: "TTS_SILERO", ms: 3600 },
  ],
  [
    { state: "listening", module: "mic", text: "› Покажи, что у меня на экране", log: "VOICE_IN", ms: 1700 },
    { state: "thinking", module: "brain", log: "VISION_SCREEN", ms: 1800 },
    { state: "speaking", module: "mic", text: "Вижу открытый редактор кода и терминал. Могу помочь с ошибкой в строке 42.", log: "TTS_SILERO", ms: 4800 },
  ],
  [
    { state: "listening", module: "mic", text: "› Открой проект и запусти сборку", log: "VOICE_IN", ms: 1600 },
    { state: "thinking", module: "shell", log: "SHELL_EXEC", ms: 1800 },
    { state: "error", module: "shell", text: "ОШИБКА КОНТУРА: npm run build завершился с кодом 1.", log: "EXIT_CODE_1", ms: 2200 },
    { state: "speaking", module: "mic", text: "Сборка упала, сэр. Но я уже нашёл причину — не хватает одной зависимости.", log: "TTS_SILERO", ms: 4600 },
  ],
];

function pickReply(cmd: string): { module: ModuleId; log: string; reply: string } {
  const c = cmd.toLowerCase();
  if (/(погод|найди|поиск|интернет|новост)/.test(c))
    return { module: "search", log: "WEB_SEARCH", reply: `Выполнил поиск по запросу «${cmd}». Нашёл три релевантных источника, сэр.` };
  if (/(запусти|открой|сборк|терминал|команд|скрипт)/.test(c))
    return { module: "shell", log: "SHELL_EXEC", reply: "Команда выполнена без ошибок. Все процессы стабильны, сэр." };
  if (/(запомни|напомни|заметк|память)/.test(c))
    return { module: "memory", log: "MEM_WRITE", reply: "Сохранил в долговременную память. Можете спросить меня об этом позже." };
  if (/(привет|здравств|доброе|jarvis|альфред)/.test(c))
    return { module: "brain", log: "GREETING", reply: "Добрый день, сэр. Все системы в норме, ядро работает на полную мощность." };
  return { module: "brain", log: "OLLAMA_INFER", reply: `Принял: «${cmd}». Обрабатываю и готов предоставить результат, сэр.` };
}

const clock = () => new Date().toLocaleTimeString("ru-RU", { hour12: false });

export function useAlfred(opts: { demo?: boolean } = {}) {
  const demoEnabled = opts.demo !== false;
  const [data, setData] = useState<FullData>(initial);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [mode, setMode] = useState<LinkMode>("connecting");
  const [flash, setFlash] = useState(0);
  const [logWords, setLogWords] = useState<string[]>(["CORE_OK", "OLLAMA", "GTX1650Ti", "NEURAL", "VOICE", "MEM"]);

  const modeRef = useRef<LinkMode>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const lastState = useRef<AlfredStatus>("idle");
  const logId = useRef(0);
  const textId = useRef(1);
  const timers = useRef<number[]>([]);
  const busyUntil = useRef(0);
  const lastActivity = useRef(Date.now());
  const lastLogMsg = useRef("");

  const pushLog = useCallback((msg: string, state: AlfredStatus) => {
    setLogs((l) => [...l.slice(-7), { id: ++logId.current, time: clock(), msg, state }]);
    setLogWords((w) => [...w.slice(-30), msg.slice(0, 14)]);
  }, []);

  const apply = useCallback(
    (p: Partial<HudData> & { active_module?: ModuleId; log?: string }) => {
      lastActivity.current = Date.now();
      setData((d) => {
        const next: FullData = { ...d };
        if (p.state) {
          next.state = p.state;
          next.pulse = p.pulse ?? STATE_META[p.state].pulse;
        } else if (p.pulse) next.pulse = p.pulse;
        const mod = p.module ?? p.active_module;
        if (mod) next.module = mod;
        if (typeof p.cpu === "number") next.cpu = p.cpu;
        if (typeof p.ram === "number") next.ram = p.ram;
        if (typeof p.gpu === "number") next.gpu = p.gpu;
        if (p.text && p.text !== d.text) {
          next.text = p.text;
          next.textId = ++textId.current;
        }
        return next;
      });
      if (p.state && p.state !== lastState.current) {
        if (p.state === "speaking") setFlash((f) => f + 1);
        lastState.current = p.state;
      }
      // бэкенд шлёт состояние ~7 раз в секунду — пишем в журнал только изменившиеся записи
      if (p.log && p.log !== lastLogMsg.current) {
        lastLogMsg.current = p.log;
        pushLog(p.log, p.state ?? lastState.current);
      }
    },
    [pushLog],
  );

  const clearTimers = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
  };

  const runScript = useCallback(
    (steps: Step[]) => {
      clearTimers();
      let acc = 0;
      steps.forEach((s) => {
        timers.current.push(
          window.setTimeout(() => {
            apply({ state: s.state, module: s.module, text: s.text, log: s.log });
          }, acc),
        );
        acc += s.ms;
      });
      timers.current.push(
        window.setTimeout(() => {
          apply({ state: "idle", module: "mic", log: "IDLE" });
        }, acc),
      );
      busyUntil.current = Date.now() + acc + 400;
    },
    [apply],
  );

  /** Отправка команды: в live-режиме — в бэкенд, иначе — симуляция */
  const ask = useCallback(
    (cmd: string) => {
      const text = cmd.trim();
      if (!text) return;
      if (modeRef.current === "live" && wsRef.current?.readyState === 1) {
        wsRef.current.send(JSON.stringify({ command: text }));
        apply({ text: "› " + text, log: "CMD_SENT" });
        return;
      }
      const r = pickReply(text);
      const steps: Step[] = [
        { state: "listening", module: "mic", text: "› " + text, log: "VOICE_IN", ms: 900 },
        { state: "thinking", module: "brain", log: "OLLAMA_INFER", ms: 1300 },
      ];
      if (r.module !== "brain") steps.push({ state: "thinking", module: r.module, log: r.log, ms: 1200 });
      steps.push({
        state: "speaking",
        module: "mic",
        text: r.reply,
        log: "TTS_SILERO",
        ms: Math.min(9000, 1200 + r.reply.length * 55),
      });
      runScript(steps);
    },
    [apply, runScript],
  );

  const testState = useCallback(
    (s: AlfredStatus) => {
      clearTimers();
      const map: Record<AlfredStatus, Step> = {
        idle: { state: "idle", module: "mic", text: "Системы в норме. Ожидаю команду, сэр.", log: "TEST_idle", ms: 0 },
        listening: { state: "listening", module: "mic", text: "Слушаю вас внимательно…", log: "TEST_listening", ms: 0 },
        thinking: { state: "thinking", module: "brain", text: "Нейросеть обрабатывает запрос...", log: "TEST_thinking", ms: 0 },
        speaking: { state: "speaking", module: "mic", text: "Вспышка ответа! Голосовой синтез активен.", log: "TEST_speaking", ms: 0 },
        error: { state: "error", module: "shell", text: "ОШИБКА КОНТУРА! Обнаружена аномалия в ядре.", log: "TEST_error", ms: 0 },
      };
      const st = map[s];
      apply({ state: st.state, module: st.module, text: st.text, log: st.log });
      busyUntil.current = Date.now() + 6000;
      if (s !== "idle") {
        timers.current.push(
          window.setTimeout(() => apply({ state: "idle", module: "mic", log: "IDLE" }), 5000),
        );
      }
    },
    [apply],
  );

  // WebSocket (ваш hud_bridge.py) с откатом в демо-режим
  useEffect(() => {
    let closed = false;
    let retry: number | undefined;
    let fallback: number | undefined;

    const setM = (m: LinkMode) => {
      modeRef.current = m;
      setMode(m);
    };

    const connect = () => {
      if (closed) return;
      try {
        const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
        wsRef.current = ws;
        ws.onopen = () => {
          clearTimeout(fallback);
          clearTimers();
          setM("live");
          pushLog("WS_LINK_OK", "idle");
        };
        ws.onmessage = (e) => {
          try {
            apply(JSON.parse(e.data));
          } catch {
            /* ignore */
          }
        };
        ws.onclose = () => {
          if (closed) return;
          if (modeRef.current === "live") setM("demo");
          retry = window.setTimeout(connect, 4000);
        };
        ws.onerror = () => ws.close();
      } catch {
        setM("demo");
      }
    };

    connect();
    fallback = window.setTimeout(() => {
      if (modeRef.current === "connecting") setM("demo");
    }, 1400);

    return () => {
      closed = true;
      clearTimeout(retry);
      clearTimeout(fallback);
      wsRef.current?.close();
    };
  }, [apply, pushLog]);

  // Демо: автономные сценарии + колебания нагрузки
  useEffect(() => {
    if (mode !== "demo" || !demoEnabled) return;
    let n = 0;
    const iv = window.setInterval(() => {
      const now = Date.now();
      if (now > busyUntil.current && now - lastActivity.current > 9000) {
        runScript(ambient[n++ % ambient.length]);
      }
    }, 1000);
    const hw = window.setInterval(() => {
      setData((d) => {
        const busy = d.state === "thinking";
        const walk = (v: number, lo: number, hi: number, bias = 0) =>
          Math.round(Math.min(hi, Math.max(lo, v + (Math.random() - 0.5) * 12 + bias)));
        return {
          ...d,
          cpu: walk(d.cpu, 6, busy ? 85 : 40, busy ? 6 : -2),
          gpu: walk(d.gpu, 3, busy ? 96 : 35, busy ? 14 : -4),
          ram: walk(d.ram, 38, 66),
        };
      });
    }, 1100);
    return () => {
      clearInterval(iv);
      clearInterval(hw);
    };
  }, [mode, runScript, demoEnabled]);

  useEffect(() => () => clearTimers(), []);

  return { data, logs, logWords, mode, flash, ask, testState, apply };
}
