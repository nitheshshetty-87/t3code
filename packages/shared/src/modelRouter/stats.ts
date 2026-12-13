import type { RoutingHistoryEntry } from "@t3tools/contracts";
import type { HistoryStats } from "./route.ts";

export function historyStatsFrom(entries: ReadonlyArray<RoutingHistoryEntry>): HistoryStats {
  const map = new Map<string, { successes: number; total: number }>();
  for (const entry of entries) {
    if (entry.outcome === "pending" || entry.outcome === "cancelled") continue;
    const key = `${entry.decision.instanceId}/${entry.decision.model}`;
    for (const category of entry.decision.classification.categories) {
      const id = `${key}|${category}`;
      const cur = map.get(id) ?? { successes: 0, total: 0 };
      cur.total += 1;
      if (entry.outcome === "success") cur.successes += 1;
      map.set(id, cur);
    }
  }
  return map;
}

export interface RoutingSummary {
  readonly total: number;
  readonly successRate: number | null;
  readonly fallbackRate: number;
  readonly escalations: number;
  readonly byModel: ReadonlyArray<{
    model: string;
    count: number;
    successRate: number | null;
    costUsd: number | null;
  }>;
}

export function summarizeHistory(entries: ReadonlyArray<RoutingHistoryEntry>): RoutingSummary {
  const finished = entries.filter((e) => e.outcome === "success" || e.outcome === "failure");
  const ok = finished.filter((e) => e.outcome === "success").length;
  const by = new Map<string, { count: number; ok: number; done: number; cost: number | null }>();
  for (const e of entries) {
    const key = `${e.decision.instanceId}/${e.decision.model}`;
    const cur = by.get(key) ?? { count: 0, ok: 0, done: 0, cost: null };
    cur.count += 1;
    if (e.outcome === "success" || e.outcome === "failure") cur.done += 1;
    if (e.outcome === "success") cur.ok += 1;
    if (e.costUsd !== undefined) cur.cost = (cur.cost ?? 0) + e.costUsd;
    by.set(key, cur);
  }
  return {
    total: entries.length,
    successRate: finished.length === 0 ? null : ok / finished.length,
    fallbackRate:
      entries.length === 0 ? 0 : entries.filter((e) => e.fallbackFrom).length / entries.length,
    escalations: entries.filter((e) => e.escalatedFrom !== undefined).length,
    byModel: [...by.entries()]
      .map(([model, v]) => ({
        model,
        count: v.count,
        successRate: v.done === 0 ? null : v.ok / v.done,
        costUsd: v.cost,
      }))
      .sort((a, b) => b.count - a.count || (a.model < b.model ? -1 : 1)),
  };
}
