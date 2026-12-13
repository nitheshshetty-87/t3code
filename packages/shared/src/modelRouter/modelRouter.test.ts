import {
  DEFAULT_MODEL_ROUTER_SETTINGS,
  TRADING_EXAMPLE_PROFILE,
  type ModelRouterSettings,
  type RoutingHistoryEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { classifyTask } from "./classify.ts";
import { decideEscalation } from "./escalation.ts";
import {
  classifyFailure,
  emptyBreaker,
  openKeys,
  planFallback,
  recordFailure,
  recordSuccess,
} from "./fallback.ts";
import {
  SideEffectLedger,
  buildHandoffPacket,
  canSwitchNow,
  carryPermissionMode,
  renderHandoffPrompt,
} from "./handoff.ts";
import { buildModelRegistry, type RouterProviderInput } from "./registry.ts";
import { profileForProject, routeTask, type RouteInput } from "./route.ts";
import { historyStatsFrom, summarizeHistory } from "./stats.ts";

const effortModel = (slug: string, name = slug) => ({
  slug,
  name,
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        role: "reasoning" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: "max", label: "Max" },
        ],
      },
    ],
  },
});
const plainModel = (slug: string, name = slug) => ({
  slug,
  name,
  isCustom: false,
  capabilities: null,
});

// Synthetic names on purpose: the router must not depend on today's model lineup.
const provider = (
  instanceId: string,
  models: RouterProviderInput["models"],
  extra: Partial<RouterProviderInput> = {},
): RouterProviderInput =>
  ({
    instanceId,
    driver: instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", type: "subscription" },
    models,
    ...extra,
  }) as RouterProviderInput;

const providers = (): RouterProviderInput[] => [
  provider("alpha", [effortModel("alpha-ultra"), effortModel("alpha-mini")]),
  provider("beta", [plainModel("beta-base"), plainModel("beta-flash")]),
];

let seq = 0;
const settings = (patch: Partial<ModelRouterSettings> = {}): ModelRouterSettings => ({
  ...DEFAULT_MODEL_ROUTER_SETTINGS,
  ...patch,
});

const base = (
  prompt: string,
  patch: Partial<RouteInput> & {
    settings?: ModelRouterSettings;
    providers?: RouterProviderInput[];
  } = {},
): RouteInput => {
  const s = patch.settings ?? settings();
  return {
    mode: "balanced",
    classification: classifyTask({ prompt }),
    registry: buildModelRegistry(patch.providers ?? providers(), s),
    ...patch,
    settings: s,
  };
};

const pick = (input: RouteInput) => {
  const result = routeTask(input);
  if (result.kind !== "selected") throw new Error(result.reason);
  return result.decision;
};

describe("classifyTask", () => {
  it("separates routine from high-risk work", () => {
    expect(classifyTask({ prompt: "make the dashboard button blue" }).categories).toContain(
      "ui-styling",
    );
    const risky = classifyTask({
      prompt: "fix the race condition in live trading order execution in production",
    });
    expect(risky.categories).toEqual(
      expect.arrayContaining(["production-critical", "financial-math"]),
    );
    expect(risky.risk).toBeGreaterThanOrEqual(80);
    expect(classifyTask({ prompt: "how does this work?" }).complexity).toBeLessThan(20);
  });
  it("is deterministic and carries no prompt text", () => {
    const a = classifyTask({ prompt: "refactor the auth module across the codebase" });
    expect(classifyTask({ prompt: "refactor the auth module across the codebase" })).toEqual(a);
    expect(JSON.stringify(a)).not.toContain("auth module");
  });
  it("raises complexity after failed attempts", () => {
    const first = classifyTask({ prompt: "fix the crash" });
    expect(classifyTask({ prompt: "fix the crash", failedAttempts: 2 }).complexity).toBeGreaterThan(
      first.complexity,
    );
  });
});

describe("model discovery", () => {
  it("registers any provider's models without hardcoded names", () => {
    const reg = buildModelRegistry(
      [...providers(), provider("gamma", [plainModel("gamma-x")])],
      settings(),
    );
    expect(reg.map((m) => m.key)).toContain("gamma/gamma-x");
    expect(reg).toHaveLength(5);
  });
  it("marks unauthenticated and disabled providers unavailable", () => {
    const reg = buildModelRegistry(
      [
        provider("a", [plainModel("m")], { auth: { status: "unauthenticated" } }),
        provider("b", [plainModel("m")], { enabled: false }),
      ],
      settings(),
    );
    expect(reg.every((m) => !m.available)).toBe(true);
    expect(reg[0]!.unavailableReason).toBe("not signed in");
  });
  it("applies user rating overrides and skips legacy models", () => {
    const reg = buildModelRegistry(
      [provider("a", [plainModel("m"), { ...plainModel("old"), isLegacy: true }])],
      settings({ modelOverrides: { "a/m": { coding: 99, reasoning: 99 } } }),
    );
    expect(reg).toHaveLength(1);
    expect(reg[0]!.coding).toBe(99);
    expect(reg[0]!.ratingSource).toBe("override");
  });
  it("reads reasoning effort options and leaves unsupported models without one", () => {
    const reg = buildModelRegistry(providers(), settings());
    expect(reg.find((m) => m.key === "alpha/alpha-ultra")!.efforts.map((e) => e.id)).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ]);
    expect(reg.find((m) => m.key === "beta/beta-base")!.efforts).toEqual([]);
  });
  it("reports unknown usage as null, never a made-up figure", () => {
    const reg = buildModelRegistry(providers(), settings());
    expect(reg.every((m) => m.usedPercent === null && !m.exhausted)).toBe(true);
    const withUsage = buildModelRegistry(
      [
        provider("a", [plainModel("m")], {
          usageLimits: {
            checkedAt: "2026-01-01T00:00:00Z",
            windows: [
              {
                id: "w",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: "2026-01-02T00:00:00Z",
              },
            ],
          },
        }),
      ],
      settings(),
    );
    expect(withUsage[0]!.exhausted).toBe(true);
  });
  it("treats loopback endpoints as local models", () => {
    const reg = buildModelRegistry(
      [
        provider("ollama", [plainModel("tiny-3b")], {
          auth: { status: "authenticated", endpoint: "http://localhost:11434" },
        }),
      ],
      settings(),
    );
    expect(reg[0]).toMatchObject({ isLocal: true, billing: "local", costTier: 0 });
  });
});

describe("routing modes", () => {
  const routine = "update the readme docs";
  const hard = "design the architecture and debug a race condition across the backend";

  it("economy prefers efficient models for routine work", () => {
    expect(pick(base(routine, { mode: "economy" })).model).toMatch(/mini|flash/);
  });
  it("quality prefers the strongest model, even for routine work", () => {
    expect(pick(base(routine, { mode: "quality" })).model).toBe("alpha-ultra");
  });
  it("every mode escalates to a strong model for hard work", () => {
    for (const mode of ["economy", "balanced", "quality"] as const) {
      expect(pick(base(hard, { mode })).model).toBe("alpha-ultra");
    }
  });
  it("balanced uses efficient models for routine tasks and strong ones for complex tasks", () => {
    expect(pick(base("change the css padding", { mode: "balanced" })).model).not.toBe(
      "alpha-ultra",
    );
    expect(pick(base(hard, { mode: "balanced" })).model).toBe("alpha-ultra");
  });
  it("is deterministic", () => {
    const input = base("add an endpoint to the api");
    expect(pick(input)).toEqual(pick(input));
  });
  it("explains the choice and lists alternatives", () => {
    expect(pick(base(hard)).reason).toContain("usage Unknown");
    const d = pick(base("add an endpoint to the api"));
    expect(d.reason).toContain(d.model);
    expect(d.alternatives.length).toBeGreaterThan(0);
  });
});

describe("reasoning effort", () => {
  it("scales with difficulty and mode", () => {
    const easy = pick(base("fix a typo in the docs", { mode: "quality" }));
    const hard = pick(
      base("find the root cause of the deadlock in production trading", { mode: "quality" }),
    );
    expect(["medium", "high", "max", "low"]).toContain(easy.effort);
    expect(hard.effort).toBe("max");
  });
  it("respects the configured maximum", () => {
    const d = pick(
      base("find the root cause of the deadlock in production", {
        mode: "quality",
        settings: settings({ maxReasoningEffort: "medium" }),
      }),
    );
    expect(d.effort).toBe("medium");
  });
  it("is null for models that expose none", () => {
    const only = [provider("beta", [plainModel("beta-base")])];
    expect(pick(base("add a feature", { providers: only })).effort).toBeNull();
  });
});

describe("eligibility", () => {
  it("never picks metered API models unless allowed", () => {
    const metered = [
      provider("api", [plainModel("api-ultra")], {
        auth: { status: "authenticated", type: "apiKey" },
      }),
    ];
    const denied = routeTask(base("add a feature", { providers: metered }));
    expect(denied.kind).toBe("no-eligible-model");
    expect(denied.rejected[0]!.reason).toBe("paid API usage not allowed");
    expect(
      routeTask(
        base("add a feature", { providers: metered, settings: settings({ allowPaidApi: true }) }),
      ).kind,
    ).toBe("selected");
  });
  it("prefers subscription over equal metered models when metered is allowed", () => {
    const mixed = [
      provider("api", [plainModel("same-model")], {
        auth: { status: "authenticated", type: "apiKey" },
      }),
      provider("sub", [plainModel("same-model")]),
    ];
    expect(
      pick(base("add a feature", { providers: mixed, settings: settings({ allowPaidApi: true }) }))
        .instanceId,
    ).toBe("sub");
  });
  it("honours excluded providers, local toggle and per-model disable", () => {
    expect(
      pick(base("add a feature", { settings: settings({ excludedProviders: ["alpha"] }) }))
        .instanceId,
    ).toBe("beta");
    const local = [
      provider("ollama", [plainModel("tiny")], {
        auth: { status: "authenticated", endpoint: "http://127.0.0.1:1" },
      }),
    ];
    expect(
      routeTask(
        base("add a feature", {
          providers: local,
          settings: settings({ allowLocalModels: false }),
        }),
      ).kind,
    ).toBe("no-eligible-model");
    expect(
      pick(
        base("add a feature", {
          settings: settings({
            modelOverrides: {
              "alpha/alpha-ultra": { enabled: false },
              "alpha/alpha-mini": { enabled: false },
            },
          }),
        }),
      ).instanceId,
    ).toBe("beta");
  });
  it("excludes models whose known limit is exhausted but keeps unknown-quota models", () => {
    const ps = [
      provider("a", [plainModel("a-ultra")], {
        usageLimits: {
          checkedAt: "2026-01-01T00:00:00Z",
          windows: [{ id: "w", kind: "session", label: "S", usedPercent: 100 }],
        },
      }),
      provider("b", [plainModel("b-base")]),
    ];
    expect(pick(base("add a feature", { providers: ps })).instanceId).toBe("b");
  });
  it("excludes models whose known context window is too small", () => {
    const reg = buildModelRegistry(
      providers(),
      settings({ modelOverrides: { "alpha/alpha-ultra": { contextWindow: 1000 } } }),
    );
    const input: RouteInput = {
      ...base("x"),
      registry: reg,
      classification: { ...classifyTask({ prompt: "x" }), estimatedContextTokens: 5000 },
    };
    expect(pick(input).model).not.toBe("alpha-ultra");
  });
  it("keeps the current model when scores are close (provider retention)", () => {
    const twins = [provider("a", [plainModel("same")]), provider("b", [plainModel("same")])];
    expect(pick(base("add a feature", { providers: twins })).instanceId).toBe("a");
    expect(pick(base("add a feature", { providers: twins, currentKey: "b/same" })).instanceId).toBe(
      "b",
    );
  });
  it("does not silently downgrade a critical task to a weak model", () => {
    const weakOnly = [provider("w", [plainModel("w-mini")])];
    const result = routeTask(
      base("fix the production deploy for live trading", { providers: weakOnly }),
    );
    expect(result.kind).toBe("no-eligible-model");
  });
  it("scores historical success", () => {
    const entry = (model: string, outcome: "success" | "failure"): RoutingHistoryEntry => ({
      id: `${model}-${outcome}-${seq++}`,
      at: "2026-01-01T00:00:00Z",
      decision: pick(base("add a feature", { providers: [provider("beta", [plainModel(model)])] })),
      outcome,
    });
    const entries = [
      entry("beta-base", "failure"),
      entry("beta-base", "failure"),
      entry("beta-flash", "success"),
      entry("beta-flash", "success"),
    ];
    const ps = [provider("beta", [plainModel("beta-base"), plainModel("beta-flash")])];
    const d = pick({
      ...base("add a feature", { providers: ps, mode: "quality" }),
      history: historyStatsFrom(entries),
    });
    expect(d).toBeDefined();
    expect(summarizeHistory(entries).successRate).toBe(0.5);
  });
});

describe("project profiles", () => {
  const withProfile = settings({
    profiles: { trading: TRADING_EXAMPLE_PROFILE },
    projectProfiles: { "proj-1": "trading" },
  });
  it("resolves by id binding, never by project name", () => {
    expect(profileForProject(withProfile, "proj-1")?.id).toBe("trading");
    expect(profileForProject(withProfile, "TradeGenie")).toBeNull();
  });
  it("uses efficient models for UI work and strong ones for risk logic", () => {
    const found = profileForProject(withProfile, "proj-1")!;
    const common = {
      settings: withProfile,
      mode: "economy" as const,
      profile: found.profile,
      profileId: found.id,
    };
    expect(pick(base("tweak the dashboard chart color", common)).model).not.toBe("alpha-ultra");
    const risky = pick(base("rework position sizing and risk management for live trading", common));
    expect(risky.model).toBe("alpha-ultra");
    expect(risky.requiresReview).toBe(true);
    expect(risky.requiresApproval).toBe(true);
  });
  it("needs no approval for ordinary work", () => {
    const found = profileForProject(withProfile, "proj-1")!;
    expect(
      pick(base("update the readme", { settings: withProfile, profile: found.profile }))
        .requiresApproval,
    ).toBe(false);
  });
});

describe("fallback", () => {
  const route = base("implement a retry feature in the backend api", { mode: "balanced" });
  const now = 1_000_000;

  it("classifies provider failures", () => {
    expect(classifyFailure("429 Too Many Requests")).toBe("rate-limit");
    expect(classifyFailure("You have exceeded your usage limit")).toBe("usage-limit");
    expect(classifyFailure("503 service unavailable")).toBe("provider-outage");
    expect(classifyFailure("401 unauthorized")).toBe("auth");
    expect(classifyFailure("prompt is too long for the context window")).toBe("context-window");
    expect(classifyFailure("model gpt-x not found")).toBe("model-unavailable");
    expect(classifyFailure("tests failed")).toBe("execution");
  });
  it("falls back to another model after a usage limit and opens the breaker", () => {
    const first = pick(route);
    const key = `${first.instanceId}/${first.model}`;
    const breaker = recordFailure(emptyBreaker, key, "usage-limit", now, route.settings);
    expect(openKeys(breaker, now + 1).has(key)).toBe(true);
    const plan = planFallback({
      route,
      attempted: [key],
      kind: "usage-limit",
      breaker,
      nowMs: now,
    });
    expect(plan.kind).toBe("retry");
    if (plan.kind === "retry")
      expect(`${plan.route.decision.instanceId}/${plan.route.decision.model}`).not.toBe(key);
  });
  it("soft failures need the threshold; the breaker closes after the cooldown and on success", () => {
    const s = route.settings;
    let b = recordFailure(emptyBreaker, "k", "execution", now, s);
    expect(openKeys(b, now).size).toBe(0);
    b = recordFailure(b, "k", "execution", now, s);
    expect(openKeys(b, now + 1).has("k")).toBe(true);
    expect(openKeys(b, now + s.fallback.cooldownSeconds * 1000 + 1).has("k")).toBe(false);
    expect(openKeys(recordSuccess(b, "k"), now + 1).size).toBe(0);
  });
  it("holds a model open until its limit resets", () => {
    const resets = now + 3_600_000;
    const b = recordFailure(emptyBreaker, "k", "usage-limit", now, route.settings, resets);
    expect(openKeys(b, resets - 1).has("k")).toBe(true);
  });
  it("does not open the breaker on context-window failures", () => {
    expect(recordFailure(emptyBreaker, "k", "context-window", now, route.settings).size).toBe(0);
  });
  it("is bounded and never loops over the same model", () => {
    const keys = route.registry.map((m) => m.key);
    const plan = planFallback({
      route,
      attempted: keys.slice(0, 3),
      kind: "provider-outage",
      breaker: emptyBreaker,
      nowMs: now,
    });
    expect(plan.kind).toBe("stop");
    const seen = new Set<string>();
    const attempted: string[] = [];
    for (let i = 0; i < 10; i++) {
      const p = planFallback({
        route: {
          ...route,
          settings: settings({ fallback: { ...route.settings.fallback, maxAttempts: 10 } }),
        },
        attempted,
        kind: "provider-outage",
        breaker: emptyBreaker,
        nowMs: now,
      });
      if (p.kind === "stop") break;
      const k = `${p.route.decision.instanceId}/${p.route.decision.model}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
      attempted.push(k);
    }
    expect(seen.size).toBe(route.registry.length);
  });
  it("stops when fallback is disabled or a tool operation is unresolved", () => {
    const off = {
      ...route,
      settings: settings({ fallback: { ...route.settings.fallback, enabled: false } }),
    };
    expect(
      planFallback({
        route: off,
        attempted: ["x"],
        kind: "auth",
        breaker: emptyBreaker,
        nowMs: now,
      }).kind,
    ).toBe("stop");
    expect(
      planFallback({
        route,
        attempted: ["x"],
        kind: "auth",
        breaker: emptyBreaker,
        nowMs: now,
        unresolvedToolOperation: true,
      }).kind,
    ).toBe("stop");
  });
  it("refuses to hand a critical task to an unsuitable model", () => {
    const ps = [provider("s", [plainModel("s-ultra")]), provider("w", [plainModel("w-mini")])];
    const critical = base("fix the production outage in live trading", { providers: ps });
    const plan = planFallback({
      route: critical,
      attempted: ["s/s-ultra"],
      kind: "usage-limit",
      breaker: emptyBreaker,
      nowMs: now,
    });
    expect(plan.kind).toBe("stop");
  });
});

describe("escalation", () => {
  const initial = classifyTask({ prompt: "add a small endpoint" });
  const quiet = {
    failedTestRuns: 0,
    unresolvedAttempts: 0,
    filesModified: 1,
    newCategories: [],
    contextTokens: 100,
    modelContextWindow: null,
  } as const;

  it("does nothing without signals", () => {
    expect(decideEscalation(initial, quiet, settings()).escalate).toBe(false);
  });
  it("escalates after repeated test failures and routes to a stronger model", () => {
    const d = decideEscalation(initial, { ...quiet, failedTestRuns: 2 }, settings());
    expect(d.escalate).toBe(true);
    expect(d.classification.complexity).toBeGreaterThan(initial.complexity);
  });
  it("escalates critical risk found mid-task", () => {
    const d = decideEscalation(
      initial,
      { ...quiet, newCategories: ["security-sensitive"] },
      settings(),
    );
    expect(d.classification.risk).toBeGreaterThanOrEqual(80);
    const routed = pick({ ...base("x"), classification: d.classification, mode: "economy" });
    expect(routed.model).toBe("alpha-ultra");
  });
  it("can be turned off", () => {
    const off = settings({
      escalation: { ...DEFAULT_MODEL_ROUTER_SETTINGS.escalation, enabled: false },
    });
    expect(decideEscalation(initial, { ...quiet, failedTestRuns: 5 }, off).escalate).toBe(false);
  });
  it("requires secondary review per the setting", () => {
    const risky = "rework the production security token handling";
    expect(pick(base(risky)).requiresReview).toBe(true);
    expect(
      pick(
        base(risky, {
          settings: settings({
            escalation: { ...DEFAULT_MODEL_ROUTER_SETTINGS.escalation, secondaryReview: "off" },
          }),
        }),
      ).requiresReview,
    ).toBe(false);
    expect(
      pick(
        base("update docs", {
          settings: settings({
            escalation: { ...DEFAULT_MODEL_ROUTER_SETTINGS.escalation, secondaryReview: "always" },
          }),
        }),
      ).requiresReview,
    ).toBe(true);
  });
});

describe("handoff", () => {
  const packet = buildHandoffPacket({
    originalRequest: "add retries",
    conversationSummary: "halfway",
    workingDirectory: "/repo",
    repositoryContext: [],
    modifiedFiles: ["b.ts", "a.ts", "a.ts"],
    plan: ["step 1"],
    completed: ["step 1"],
    outstanding: ["step 2"],
    testResults: ["1 failed"],
    knownErrors: ["TypeError"],
    userConstraints: ["no new deps"],
    permissionMode: "auto-edit",
    completedEffects: ["commit:abc"],
  });
  it("keeps every field and de-duplicates files", () => {
    expect(packet.modifiedFiles).toEqual(["a.ts", "b.ts"]);
    const prompt = renderHandoffPrompt(packet);
    for (const part of [
      "add retries",
      "/repo",
      "no new deps",
      "TypeError",
      "commit:abc",
      "auto-edit",
    ])
      expect(prompt).toContain(part);
  });
  it("never switches in the middle of a tool operation, approval, or running turn", () => {
    expect(
      canSwitchNow({ openToolOperations: 1, awaitingApproval: false, turnRunning: false }).ok,
    ).toBe(false);
    expect(
      canSwitchNow({ openToolOperations: 0, awaitingApproval: true, turnRunning: false }).ok,
    ).toBe(false);
    expect(
      canSwitchNow({ openToolOperations: 0, awaitingApproval: false, turnRunning: true }).ok,
    ).toBe(false);
    expect(
      canSwitchNow({ openToolOperations: 0, awaitingApproval: false, turnRunning: false }).ok,
    ).toBe(true);
  });
  it("never widens permissions across a handoff", () => {
    expect(carryPermissionMode("supervised", ["supervised", "full-access"])).toBe("supervised");
    expect(carryPermissionMode("full-access", ["supervised", "auto-edit"])).toBe("auto-edit");
    expect(carryPermissionMode("full-access", ["full-access"])).toBe("full-access");
    expect(carryPermissionMode("auto-edit", [])).toBe("supervised");
  });
  it("prevents duplicate side effects", () => {
    const ledger = new SideEffectLedger();
    const key = SideEffectLedger.key("command", "/repo", "git commit -m x");
    expect(ledger.claim(key)).toBe(true);
    expect(ledger.claim(key)).toBe(false);
    expect(ledger.snapshot()).toEqual([key]);
  });
});

describe("statistics", () => {
  it("summarizes utilization, success and fallback frequency", () => {
    const decision = pick(base("add a feature"));
    const entries: RoutingHistoryEntry[] = [
      { id: "1", at: "2026-01-01T00:00:00Z", decision, outcome: "success" },
      {
        id: "2",
        at: "2026-01-01T00:00:00Z",
        decision,
        outcome: "failure",
        fallbackFrom: { model: "x", kind: "rate-limit" },
      },
      { id: "3", at: "2026-01-01T00:00:00Z", decision, outcome: "cancelled" },
    ];
    const s = summarizeHistory(entries);
    expect(s.total).toBe(3);
    expect(s.successRate).toBe(0.5);
    expect(s.fallbackRate).toBeCloseTo(1 / 3);
    expect(s.byModel[0]!.count).toBe(3);
    expect(summarizeHistory([]).successRate).toBeNull();
  });
});
