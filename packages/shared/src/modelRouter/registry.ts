import type {
  ModelRatingOverride,
  ModelRouterSettings,
  RoutingEffort,
  ServerProvider,
} from "@t3tools/contracts";

export type RouterProviderInput = Pick<
  ServerProvider,
  "instanceId" | "driver" | "enabled" | "installed" | "status" | "auth" | "models"
> &
  Partial<Pick<ServerProvider, "displayName" | "usageLimits" | "availability">>;

export type Billing = "subscription" | "metered" | "local" | "unknown";

export interface EffortOption {
  readonly id: string;
  readonly level: number;
}

export interface RoutableModel {
  /** `<instanceId>/<model>`; the key settings and history use. */
  readonly key: string;
  readonly instanceId: string;
  readonly driver: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly name: string;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly authenticated: boolean;
  readonly billing: Billing;
  readonly isLocal: boolean;
  /** 0–100. Inferred from the model's name unless the user overrides it. */
  readonly coding: number;
  readonly reasoning: number;
  readonly latencyMs: number;
  /** 0 free/local … 5 premium. */
  readonly costTier: number;
  readonly contextWindow: number | null;
  readonly supportsTools: boolean;
  /** Null when the provider does not say; unknown never excludes a model. */
  readonly supportsVision: boolean | null;
  readonly enabled: boolean;
  readonly effortOptionId: string | null;
  readonly efforts: ReadonlyArray<EffortOption>;
  /** Highest used share of any applicable limit. Null means Unknown; it is never estimated. */
  readonly usedPercent: number | null;
  readonly exhausted: boolean;
  readonly resetsAt: string | null;
  readonly ratingSource: "inferred" | "override";
}

export const EFFORT_LEVELS: ReadonlyArray<RoutingEffort> = ["none", "low", "medium", "high", "max"];
export const effortLevel = (effort: RoutingEffort) => EFFORT_LEVELS.indexOf(effort);

/** Maps a provider's own effort id onto the shared 0–4 scale. Unknown ids are skipped, not guessed. */
export function effortLevelFromId(id: string): number | null {
  const value = id.toLowerCase();
  if (/^(none|off|minimal|min)$/.test(value)) return 0;
  if (/^(low|light)$/.test(value)) return 1;
  if (/^(medium|med|default|normal|standard)$/.test(value)) return 2;
  if (/^(high)$/.test(value)) return 3;
  if (/^(xhigh|x-high|extra-?high|max|maximum|ultra|ultrathink)$/.test(value)) return 4;
  return null;
}

const EFFICIENT = /(haiku|mini|flash|lite|nano|luna|spark|small|fast|turbo|instant|\b[1-9]b\b)/i;
const STRONG = /(opus|\bpro\b|max|ultra|sol\b|astra|large|thinking|reasoner|\bo[1-9]\b|fable)/i;

function inferRatings(slug: string, name: string, local: boolean) {
  const text = `${slug} ${name}`;
  let tier: "efficient" | "mid" | "strong" = "mid";
  if (EFFICIENT.test(text)) tier = "efficient";
  else if (STRONG.test(text)) tier = "strong";
  const base = {
    efficient: { coding: 62, reasoning: 52, latencyMs: 2000, costTier: 1 },
    mid: { coding: 80, reasoning: 76, latencyMs: 5000, costTier: 3 },
    strong: { coding: 92, reasoning: 94, latencyMs: 9000, costTier: 5 },
  }[tier];
  return local
    ? { coding: base.coding - 12, reasoning: base.reasoning - 14, latencyMs: 3500, costTier: 0 }
    : base;
}

function detectBilling(provider: RouterProviderInput, local: boolean): Billing {
  if (local) return "local";
  const type = `${provider.auth.type ?? ""} ${provider.auth.label ?? ""}`.toLowerCase();
  if (/\bapi[\s_-]?key\b|\bapi\b|metered|pay[\s-]?as/.test(type)) return "metered";
  if (
    /subscription|chatgpt|plus|pro\b|max\b|team|enterprise|oauth|login|account|claude\.ai/.test(
      type,
    )
  )
    return "subscription";
  return "unknown";
}

function isLocalProvider(provider: RouterProviderInput): boolean {
  const driver = provider.driver.toLowerCase();
  if (/ollama|lmstudio|llamacpp|local/.test(driver)) return true;
  const endpoint = provider.auth.endpoint;
  if (endpoint) {
    try {
      const host = new URL(endpoint).hostname;
      return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    } catch {
      return false;
    }
  }
  return false;
}

function effortDescriptor(model: RouterProviderInput["models"][number]) {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const select = descriptors.filter((d) => d.type === "select");
  const found =
    select.find((d) => d.role === "reasoning") ??
    select.find((d) => /effort|reasoning|thought|thinking/i.test(d.id));
  if (!found || found.type !== "select") return null;
  const efforts: EffortOption[] = [];
  for (const option of found.options) {
    const level = effortLevelFromId(option.id);
    if (level !== null) efforts.push({ id: option.id, level });
  }
  return efforts.length > 0 ? { optionId: found.id, efforts } : null;
}

function usageFor(provider: RouterProviderInput, slug: string) {
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable || limits.needsUsageAccess) return null;
  const applicable = limits.windows.filter((w) => !w.modelIds || w.modelIds.includes(slug));
  if (applicable.length === 0) return null;
  const worst = applicable.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return { usedPercent: worst.usedPercent, resetsAt: worst.resetsAt ?? null };
}

/** Builds the routing registry from whatever providers the environment currently has. */
export function buildModelRegistry(
  providers: ReadonlyArray<RouterProviderInput>,
  settings: Pick<ModelRouterSettings, "modelOverrides">,
): ReadonlyArray<RoutableModel> {
  const out: RoutableModel[] = [];
  for (const provider of providers) {
    const local = isLocalProvider(provider);
    const billing = detectBilling(provider, local);
    const authenticated = provider.auth.status !== "unauthenticated";
    let unavailableReason: string | null = null;
    if (!provider.enabled) unavailableReason = "provider disabled";
    else if (!provider.installed) unavailableReason = "not installed";
    else if (provider.status === "error" || provider.status === "disabled")
      unavailableReason = "provider unavailable";
    else if (provider.auth.status === "unauthenticated") unavailableReason = "not signed in";
    for (const model of provider.models) {
      if (model.isLegacy) continue;
      const key = `${provider.instanceId}/${model.slug}`;
      const override: ModelRatingOverride | undefined = settings.modelOverrides[key];
      const inferred = inferRatings(model.slug, model.name, local);
      const effort = effortDescriptor(model);
      const usage = usageFor(provider, model.slug);
      out.push({
        key,
        instanceId: provider.instanceId,
        driver: provider.driver,
        providerLabel: provider.displayName ?? provider.driver,
        model: model.slug,
        name: model.name,
        available: unavailableReason === null,
        unavailableReason,
        authenticated,
        billing,
        isLocal: local,
        coding: override?.coding ?? inferred.coding,
        reasoning: override?.reasoning ?? inferred.reasoning,
        latencyMs: override?.latencyMs ?? inferred.latencyMs,
        costTier: override?.costTier ?? inferred.costTier,
        contextWindow: override?.contextWindow ?? null,
        supportsTools: true,
        supportsVision: null,
        enabled: override?.enabled ?? true,
        effortOptionId: effort?.optionId ?? null,
        efforts: effort?.efforts ?? [],
        usedPercent: usage?.usedPercent ?? null,
        exhausted: (usage?.usedPercent ?? 0) >= 100,
        resetsAt: usage?.resetsAt ?? null,
        ratingSource:
          override?.coding !== undefined || override?.reasoning !== undefined
            ? "override"
            : "inferred",
      });
    }
  }
  return out;
}
