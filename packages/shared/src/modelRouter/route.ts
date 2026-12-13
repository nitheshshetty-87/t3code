import {
  DEFAULT_MODEL_ROUTER_SETTINGS,
  type ModelRouterMode,
  type ModelRouterProfile,
  type ModelRouterSettings,
  type ModelRouterWeights,
  type RoutingDecision,
  type RoutingEffort,
  type TaskCategory,
  type TaskClassification,
} from "@t3tools/contracts";
import { EFFORT_LEVELS, effortLevel, type RoutableModel } from "./registry.ts";

export const MODE_WEIGHTS: Readonly<Record<ModelRouterMode, ModelRouterWeights>> = {
  economy: {
    suitability: 0.15,
    coding: 0.08,
    reasoning: 0.08,
    usage: 0.15,
    cost: 0.27,
    latency: 0.15,
    preference: 0.05,
    history: 0.07,
  },
  balanced: {
    suitability: 0.25,
    coding: 0.15,
    reasoning: 0.15,
    usage: 0.1,
    cost: 0.1,
    latency: 0.08,
    preference: 0.05,
    history: 0.12,
  },
  quality: {
    suitability: 0.2,
    coding: 0.27,
    reasoning: 0.27,
    usage: 0.03,
    cost: 0.01,
    latency: 0.02,
    preference: 0.05,
    history: 0.15,
  },
};

/** Success stats per `<modelKey>|<category>`, from local routing history. */
export type HistoryStats = ReadonlyMap<
  string,
  { readonly successes: number; readonly total: number }
>;

export interface RouteInput {
  readonly mode: ModelRouterMode;
  readonly classification: TaskClassification;
  readonly registry: ReadonlyArray<RoutableModel>;
  readonly settings: ModelRouterSettings;
  readonly profile?: ModelRouterProfile | null;
  readonly profileId?: string | null;
  /** Model keys the caller already tried or that the circuit breaker holds open. */
  readonly excludedKeys?: ReadonlySet<string>;
  /** The model the thread runs on now. Switching away costs context, so it gets a small edge. */
  readonly currentKey?: string | null;
  readonly history?: HistoryStats;
}

export interface Rejection {
  readonly key: string;
  readonly reason: string;
}

export interface ScoredModel {
  readonly model: RoutableModel;
  readonly score: number;
}

export type RouteResult =
  | {
      readonly kind: "selected";
      readonly decision: RoutingDecision;
      readonly rejected: ReadonlyArray<Rejection>;
    }
  | {
      /** Nothing meets the task's mandatory requirements. The router never quietly picks a weaker model. */
      readonly kind: "no-eligible-model";
      readonly reason: string;
      readonly rejected: ReadonlyArray<Rejection>;
    };

export const rating = (m: Pick<RoutableModel, "coding" | "reasoning">) =>
  (m.coding + m.reasoning) / 2;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function resolveWeights(
  mode: ModelRouterMode,
  settings: ModelRouterSettings,
): ModelRouterWeights {
  return { ...MODE_WEIGHTS[mode], ...settings.weights[mode] };
}

function isStrongTask(c: TaskClassification, profile: ModelRouterProfile | null | undefined) {
  const strongCategory = profile
    ? c.categories.some((cat) => profile.strongCategories.includes(cat))
    : false;
  return strongCategory || c.risk >= 70 || c.complexity >= 78;
}

function isEfficientTask(c: TaskClassification, profile: ModelRouterProfile | null | undefined) {
  if (c.risk >= 50 || c.complexity >= 50) return false;
  return profile ? c.categories.every((cat) => profile.efficientCategories.includes(cat)) : true;
}

/** The weakest blended rating a model may have for this task. */
export function requiredRating(
  c: TaskClassification,
  profile: ModelRouterProfile | null | undefined,
): number {
  if (isStrongTask(c, profile)) return profile?.strongMinRating ?? 85;
  return 0;
}

/** The rating the task would ideally get, shifted by mode. */
export function targetRating(c: TaskClassification, mode: ModelRouterMode): number {
  const shift = mode === "economy" ? -12 : mode === "quality" ? 12 : 0;
  return Math.max(30, Math.min(98, 28 + 0.6 * c.complexity + 0.25 * c.risk + shift));
}

export function pickEffort(
  model: RoutableModel,
  c: TaskClassification,
  mode: ModelRouterMode,
  settings: ModelRouterSettings,
  profile: ModelRouterProfile | null | undefined,
): { readonly id: string; readonly level: RoutingEffort } | null {
  if (model.efforts.length === 0) return null;
  const need = c.complexity * 0.6 + c.risk * 0.4;
  let desired = need < 25 ? 1 : need < 50 ? 2 : need < 75 ? 3 : 4;
  // Economy trims effort on routine work only; risky work keeps its effort.
  if (mode === "economy" && c.risk < 60) desired -= 1;
  if (mode === "quality") desired += 1;
  const cap = Math.min(
    effortLevel(settings.maxReasoningEffort),
    profile?.maxReasoningEffort ? effortLevel(profile.maxReasoningEffort) : 4,
  );
  desired = Math.max(0, Math.min(desired, cap));
  const sorted = [...model.efforts].sort((a, b) => a.level - b.level);
  const atOrBelow = sorted.filter((e) => e.level <= desired);
  const chosen = atOrBelow.length > 0 ? atOrBelow[atOrBelow.length - 1]! : sorted[0]!;
  return { id: chosen.id, level: EFFORT_LEVELS[chosen.level] ?? "medium" };
}

function eligibility(m: RoutableModel, input: RouteInput, minRating: number): string | null {
  const { settings, classification: c, excludedKeys, profile } = input;
  if (!m.enabled) return "disabled for routing";
  if (!m.available) return m.unavailableReason ?? "unavailable";
  if (!m.authenticated) return "not authenticated";
  if (excludedKeys?.has(m.key)) return "already tried or cooling down";
  const excluded = [...settings.excludedProviders, ...(profile?.excludedProviders ?? [])];
  if (excluded.includes(m.instanceId) || excluded.includes(m.driver)) return "provider excluded";
  if (m.isLocal && !settings.allowLocalModels) return "local models disabled";
  if (m.billing === "metered" && !settings.allowPaidApi) return "paid API usage not allowed";
  if (m.exhausted) return "usage limit reached";
  if (c.needsTools && !m.supportsTools) return "no tool use";
  if (c.needsVision && m.supportsVision === false) return "no image input";
  if (m.contextWindow !== null && c.estimatedContextTokens > m.contextWindow * 0.9)
    return "context window too small";
  if (minRating > 0 && rating(m) < minRating) return "too weak for this task";
  return null;
}

function historyScore(input: RouteInput, key: string): number {
  if (!input.history) return 0.5;
  let successes = 0;
  let total = 0;
  for (const category of input.classification.categories) {
    const entry = input.history.get(`${key}|${category}`);
    if (entry) {
      successes += entry.successes;
      total += entry.total;
    }
  }
  return (successes + 1) / (total + 2);
}

export function scoreModel(m: RoutableModel, input: RouteInput): number {
  const w = resolveWeights(input.mode, input.settings);
  const target = targetRating(input.classification, input.mode);
  const r = rating(m);
  const overPenalty = input.mode === "economy" ? 1 : input.mode === "balanced" ? 0.5 : 0;
  const suitability = clamp01(
    r < target ? 1 - (target - r) / 40 : 1 - (overPenalty * (r - target)) / 70,
  );
  const usage = m.usedPercent === null ? 0.5 : 1 - m.usedPercent / 100;
  const subscriptionBonus =
    input.settings.preferSubscription && (m.billing === "subscription" || m.billing === "local")
      ? 0.2
      : 0;
  const preferred = [
    ...input.settings.preferredProviders,
    ...(input.profile?.preferredProviders ?? []),
  ];
  const preference = clamp01(
    (preferred.includes(m.instanceId) || preferred.includes(m.driver) ? 1 : 0.5) +
      (input.currentKey === m.key ? 0.25 : 0),
  );
  return (
    w.suitability * suitability +
    w.coding * (m.coding / 100) +
    w.reasoning * (m.reasoning / 100) +
    w.usage * clamp01(usage + subscriptionBonus) +
    w.cost * (m.isLocal ? 1 : 1 - m.costTier / 5) +
    w.latency * (1 - Math.min(m.latencyMs, 20000) / 20000) +
    w.preference * preference +
    w.history * historyScore(input, m.key)
  );
}

function explain(
  input: RouteInput,
  chosen: RoutableModel,
  effort: { level: RoutingEffort } | null,
): string {
  const c = input.classification;
  const parts = [
    `${input.mode[0]!.toUpperCase()}${input.mode.slice(1)}`,
    `${c.categories[0] ?? "task"} (complexity ${c.complexity}, risk ${c.risk})`,
    `→ ${chosen.name}`,
  ];
  if (effort) parts.push(`${effort.level} effort`);
  const extras = [
    chosen.billing === "local"
      ? "local"
      : chosen.billing === "subscription"
        ? "subscription"
        : null,
    chosen.usedPercent === null ? "usage Unknown" : `${Math.round(chosen.usedPercent)}% used`,
    input.currentKey === chosen.key ? "kept current model" : null,
    input.profileId ? `profile ${input.profileId}` : null,
  ].filter((x): x is string => x !== null);
  return `${parts.join(" ")}; ${extras.join(", ")}`;
}

const REVIEW_FALLBACK_RISK = 70;

export function routeTask(input: RouteInput): RouteResult {
  const { classification: c, settings, profile } = input;
  const minRating = requiredRating(c, profile);
  const rejected: Rejection[] = [];
  const eligible: RoutableModel[] = [];
  for (const m of input.registry) {
    const reason = eligibility(m, input, minRating);
    if (reason) rejected.push({ key: m.key, reason });
    else eligible.push(m);
  }
  if (eligible.length === 0) {
    return {
      kind: "no-eligible-model",
      reason:
        minRating > 0
          ? `No available model meets the strength this ${c.categories[0] ?? "task"} needs (rating ≥ ${minRating}).`
          : "No available model can run this task.",
      rejected,
    };
  }
  let pool = eligible;
  // An efficient pick is only honoured for routine work; otherwise rank everyone.
  if (input.mode === "economy" && isEfficientTask(c, profile)) {
    const cheap = eligible.filter((m) => rating(m) <= targetRating(c, "balanced") + 15);
    if (cheap.length > 0) pool = cheap;
  }
  const scored: ScoredModel[] = pool
    .map((model) => ({ model, score: scoreModel(model, input) }))
    .sort((a, b) => b.score - a.score || (a.model.key < b.model.key ? -1 : 1));
  const best = scored[0]!;
  const effort = pickEffort(best.model, c, input.mode, settings, profile);
  const review = settings.escalation.secondaryReview;
  const reviewThreshold = profile?.reviewRiskThreshold ?? REVIEW_FALLBACK_RISK;
  const decision: RoutingDecision = {
    mode: input.mode,
    instanceId: best.model.instanceId,
    model: best.model.model,
    effort: effort?.level ?? null,
    reason: explain(input, best.model, effort),
    classification: c,
    alternatives: scored.slice(1, 4).map((s) => ({
      instanceId: s.model.instanceId,
      model: s.model.model,
      score: Math.round(s.score * 1000) / 1000,
    })),
    profileId: input.profileId ?? null,
    requiresReview: review === "always" || (review === "high-risk" && c.risk >= reviewThreshold),
    requiresApproval: profile
      ? c.categories.some((cat: TaskCategory) => profile.approvalCategories.includes(cat))
      : false,
  };
  return { kind: "selected", decision, rejected };
}

export function resolveMode(
  requested: ModelRouterMode | undefined,
  settings: ModelRouterSettings,
  profile: ModelRouterProfile | null | undefined,
): ModelRouterMode {
  return (
    requested ?? profile?.mode ?? settings.defaultMode ?? DEFAULT_MODEL_ROUTER_SETTINGS.defaultMode
  );
}

export function profileForProject(
  settings: ModelRouterSettings,
  projectId: string | undefined,
): { readonly id: string; readonly profile: ModelRouterProfile } | null {
  if (!projectId) return null;
  const id = settings.projectProfiles[projectId];
  const profile = id === undefined ? undefined : settings.profiles[id];
  return id !== undefined && profile !== undefined ? { id, profile } : null;
}
