import { useCallback, useEffect, useState } from "react";
import type { AvatarModelRef } from "../components/Avatar3D";

export interface ModelEntry {
  name: string;
  url: string;
}

interface ServerInfo {
  models: ModelEntry[];
  selected: string;
}

const prettify = (name: string) => name.replace(/\.(vrm|glb|gltf)$/i, "").replace(/[_-]+/g, " ");

/**
 * Список моделей из папки Alfred/models и выбранная модель.
 * Если бэкенда нет (демо/превью) — работает только встроенный Альфред.
 */
export function useAvatarServer(poll = false) {
  const [info, setInfo] = useState<ServerInfo>({ models: [], selected: "" });
  const [online, setOnline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/avatar", { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as ServerInfo;
      if (!Array.isArray(j.models)) throw new Error("bad json");
      setInfo((prev) =>
        prev.selected === j.selected && prev.models.length === j.models.length && prev.models.every((m, i) => m.name === j.models[i].name)
          ? prev
          : j,
      );
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!poll) return;
    const id = window.setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [poll, refresh]);

  const select = useCallback(async (name: string) => {
    setInfo((p) => ({ ...p, selected: name }));
    try {
      await fetch("/api/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: name }),
      });
    } catch {
      /* без бэкенда выбор живёт только в этой вкладке */
    }
  }, []);

  const selected: AvatarModelRef | null = info.selected
    ? (() => {
        const m = info.models.find((x) => x.name === info.selected);
        return m ? { url: m.url, label: prettify(m.name) } : null;
      })()
    : null;

  return { models: info.models, selectedName: info.selected, selected, online, select, refresh };
}

export { prettify };
