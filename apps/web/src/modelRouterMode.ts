import type { ModelRouterMode } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3code:model-router-mode";
const MODES: ReadonlyArray<ModelRouterMode> = ["economy", "balanced", "quality"];
const listeners = new Set<() => void>();

function read(): ModelRouterMode | null {
  try {
    const value = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    return MODES.find((mode) => mode === value) ?? null;
  } catch {
    return null;
  }
}

let current = read();

/** Null means the user picks the model by hand, as before. A device preference, not a server setting. */
export function getModelRouterMode(): ModelRouterMode | null {
  return current;
}

export function setModelRouterMode(mode: ModelRouterMode | null) {
  current = mode;
  try {
    if (mode === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable; the choice then lasts until reload.
  }
  for (const listener of listeners) listener();
}

export function useModelRouterMode(): ModelRouterMode | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getModelRouterMode,
    () => null,
  );
}
