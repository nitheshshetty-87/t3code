import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Automatic routing presets. Absent means the user picked a model by hand. */
export const ModelRouterMode = Schema.Literals(["economy", "balanced", "quality"]);
export type ModelRouterMode = typeof ModelRouterMode.Type;

export const TaskCategory = Schema.Literals([
  "simple-question",
  "documentation",
  "ui-styling",
  "routine-feature",
  "bug-fix",
  "complex-debugging",
  "multi-file-refactor",
  "backend",
  "database-migration",
  "architecture",
  "financial-math",
  "security-sensitive",
  "production-critical",
  "code-review",
  "test-generation",
]);
export type TaskCategory = typeof TaskCategory.Type;

export const RoutingEffort = Schema.Literals(["none", "low", "medium", "high", "max"]);
export type RoutingEffort = typeof RoutingEffort.Type;

/** What the classifier concluded. Contains no prompt text. */
export const TaskClassification = Schema.Struct({
  categories: Schema.Array(TaskCategory),
  /** 0 trivial … 100 hardest. */
  complexity: Schema.Number,
  /** 0 harmless … 100 production/financial/security critical. */
  risk: Schema.Number,
  needsTools: Schema.Boolean,
  needsVision: Schema.Boolean,
  /** Rough tokens the turn is expected to need in context. */
  estimatedContextTokens: Schema.Number,
});
export type TaskClassification = typeof TaskClassification.Type;

export const ModelRouterWeights = Schema.Struct({
  suitability: Schema.Number,
  coding: Schema.Number,
  reasoning: Schema.Number,
  usage: Schema.Number,
  cost: Schema.Number,
  latency: Schema.Number,
  preference: Schema.Number,
  history: Schema.Number,
});
export type ModelRouterWeights = typeof ModelRouterWeights.Type;

export const ModelRouterWeightOverrides = Schema.Struct({
  suitability: Schema.optionalKey(Schema.Number),
  coding: Schema.optionalKey(Schema.Number),
  reasoning: Schema.optionalKey(Schema.Number),
  usage: Schema.optionalKey(Schema.Number),
  cost: Schema.optionalKey(Schema.Number),
  latency: Schema.optionalKey(Schema.Number),
  preference: Schema.optionalKey(Schema.Number),
  history: Schema.optionalKey(Schema.Number),
});
export type ModelRouterWeightOverrides = typeof ModelRouterWeightOverrides.Type;

/** User corrections to the inferred rating of one model. Ratings are 0–100. */
export const ModelRatingOverride = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  coding: Schema.optionalKey(Schema.Number),
  reasoning: Schema.optionalKey(Schema.Number),
  latencyMs: Schema.optionalKey(Schema.Number),
  /** 0 free/local … 5 premium. */
  costTier: Schema.optionalKey(Schema.Number),
  contextWindow: Schema.optionalKey(Schema.Number),
});
export type ModelRatingOverride = typeof ModelRatingOverride.Type;

/** A routing policy that applies to the projects bound to it. Never keyed by project name in code. */
export const ModelRouterProfile = Schema.Struct({
  label: TrimmedNonEmptyString,
  mode: Schema.optionalKey(ModelRouterMode),
  maxReasoningEffort: Schema.optionalKey(RoutingEffort),
  /** Categories that must run on a strong model, whatever the mode. */
  strongCategories: Schema.Array(TaskCategory),
  /** Categories an efficient model may take even in quality mode. */
  efficientCategories: Schema.Array(TaskCategory),
  /** Lowest model strength (0–100 coding+reasoning blend) the strong categories accept. */
  strongMinRating: Schema.Number,
  /** Risk at or above this requires a second-model review before the work is considered done. */
  reviewRiskThreshold: Schema.Number,
  /** Categories whose production-facing actions need explicit user approval. */
  approvalCategories: Schema.Array(TaskCategory),
  preferredProviders: Schema.Array(TrimmedNonEmptyString),
  excludedProviders: Schema.Array(TrimmedNonEmptyString),
});
export type ModelRouterProfile = typeof ModelRouterProfile.Type;

const FallbackSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Models tried for one turn, including the first. */
  maxAttempts: Schema.Number,
  cooldownSeconds: Schema.Number,
  /** Consecutive failures before a model is skipped for the cooldown. */
  breakerThreshold: Schema.Number,
});

const EscalationSettings = Schema.Struct({
  enabled: Schema.Boolean,
  failedTestThreshold: Schema.Number,
  secondaryReview: Schema.Literals(["off", "high-risk", "always"]),
});

export const ModelRouterSettings = Schema.Struct({
  enabled: Schema.Boolean,
  defaultMode: ModelRouterMode,
  preferSubscription: Schema.Boolean,
  /** Metered API usage is never chosen unless this is true. */
  allowPaidApi: Schema.Boolean,
  allowLocalModels: Schema.Boolean,
  maxReasoningEffort: RoutingEffort,
  preferredProviders: Schema.Array(TrimmedNonEmptyString),
  excludedProviders: Schema.Array(TrimmedNonEmptyString),
  fallback: FallbackSettings,
  escalation: EscalationSettings,
  weights: Schema.Struct({
    economy: Schema.optionalKey(ModelRouterWeightOverrides),
    balanced: Schema.optionalKey(ModelRouterWeightOverrides),
    quality: Schema.optionalKey(ModelRouterWeightOverrides),
  }),
  /** Keyed by `<instanceId>/<model>`. */
  modelOverrides: Schema.Record(Schema.String, ModelRatingOverride),
  profiles: Schema.Record(Schema.String, ModelRouterProfile),
  /** Project id → profile id. */
  projectProfiles: Schema.Record(Schema.String, Schema.String),
  /** Routing records stay on this machine. Nothing is sent anywhere unless this is true. */
  externalReporting: Schema.Boolean,
  historyLimit: Schema.Number,
});
export type ModelRouterSettings = typeof ModelRouterSettings.Type;

export const DEFAULT_MODEL_ROUTER_SETTINGS: ModelRouterSettings = {
  enabled: true,
  defaultMode: "balanced",
  preferSubscription: true,
  allowPaidApi: false,
  allowLocalModels: true,
  maxReasoningEffort: "max",
  preferredProviders: [],
  excludedProviders: [],
  fallback: { enabled: true, maxAttempts: 3, cooldownSeconds: 300, breakerThreshold: 2 },
  escalation: { enabled: true, failedTestThreshold: 2, secondaryReview: "high-risk" },
  weights: {},
  modelOverrides: {},
  profiles: {},
  projectProfiles: {},
  externalReporting: false,
  historyLimit: 500,
};

export const ModelRouterSettingsField = ModelRouterSettings.pipe(
  Schema.withDecodingDefault(Effect.succeed(DEFAULT_MODEL_ROUTER_SETTINGS)),
);

/** Example profile for financial/algorithmic trading codebases. Offered, never applied by name. */
export const TRADING_EXAMPLE_PROFILE: ModelRouterProfile = {
  label: "Trading & financial systems",
  maxReasoningEffort: "max",
  strongCategories: [
    "production-critical",
    "financial-math",
    "security-sensitive",
    "complex-debugging",
    "database-migration",
    "architecture",
  ],
  efficientCategories: ["ui-styling", "documentation", "simple-question", "routine-feature"],
  strongMinRating: 80,
  reviewRiskThreshold: 60,
  approvalCategories: ["production-critical", "financial-math"],
  preferredProviders: [],
  excludedProviders: [],
};

export const RoutingFailureKind = Schema.Literals([
  "usage-limit",
  "rate-limit",
  "provider-outage",
  "model-unavailable",
  "auth",
  "context-window",
  "execution",
]);
export type RoutingFailureKind = typeof RoutingFailureKind.Type;

export const RoutingCandidateSummary = Schema.Struct({
  instanceId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  score: Schema.Number,
});

/** One routing choice. Carries no prompt, source or credentials. */
export const RoutingDecision = Schema.Struct({
  mode: ModelRouterMode,
  instanceId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  effort: Schema.NullOr(RoutingEffort),
  reason: Schema.String,
  classification: TaskClassification,
  alternatives: Schema.Array(RoutingCandidateSummary),
  profileId: Schema.NullOr(Schema.String),
  /** A stronger model should review the result before it is accepted. */
  requiresReview: Schema.Boolean,
  /** The user must approve production-facing actions in this turn. */
  requiresApproval: Schema.Boolean,
});
export type RoutingDecision = typeof RoutingDecision.Type;

export const RoutingHistoryEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  at: IsoDateTime,
  threadId: Schema.optional(TrimmedNonEmptyString),
  projectId: Schema.optional(TrimmedNonEmptyString),
  decision: RoutingDecision,
  outcome: Schema.Literals(["pending", "success", "failure", "cancelled"]),
  durationMs: Schema.optional(Schema.Number),
  fallbackFrom: Schema.optional(Schema.Struct({ model: Schema.String, kind: RoutingFailureKind })),
  escalatedFrom: Schema.optional(Schema.String),
  tokens: Schema.optional(Schema.Number),
  costUsd: Schema.optional(Schema.Number),
});
export type RoutingHistoryEntry = typeof RoutingHistoryEntry.Type;

/** What the router tells a client about one model. Never carries credentials. */
export const ModelRouterModelView = Schema.Struct({
  key: Schema.String,
  instanceId: TrimmedNonEmptyString,
  providerLabel: Schema.String,
  model: TrimmedNonEmptyString,
  name: Schema.String,
  available: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String),
  billing: Schema.Literals(["subscription", "metered", "local", "unknown"]),
  coding: Schema.Number,
  reasoning: Schema.Number,
  latencyMs: Schema.Number,
  costTier: Schema.Number,
  enabled: Schema.Boolean,
  efforts: Schema.Array(Schema.String),
  /** Null is Unknown: the provider does not report it. */
  usedPercent: Schema.NullOr(Schema.Number),
  circuitOpenUntil: Schema.NullOr(IsoDateTime),
  ratingSource: Schema.Literals(["inferred", "override"]),
});
export type ModelRouterModelView = typeof ModelRouterModelView.Type;

export const ModelRouterSummary = Schema.Struct({
  total: Schema.Number,
  successRate: Schema.NullOr(Schema.Number),
  fallbackRate: Schema.Number,
  escalations: Schema.Number,
  byModel: Schema.Array(
    Schema.Struct({
      model: Schema.String,
      count: Schema.Number,
      successRate: Schema.NullOr(Schema.Number),
      costUsd: Schema.NullOr(Schema.Number),
    }),
  ),
});
export type ModelRouterSummary = typeof ModelRouterSummary.Type;

export const ModelRouterOverview = Schema.Struct({
  models: Schema.Array(ModelRouterModelView),
  history: Schema.Array(RoutingHistoryEntry),
  summary: ModelRouterSummary,
});
export type ModelRouterOverview = typeof ModelRouterOverview.Type;

/** Sent with a message to have the server choose the model. Omit it to keep a manual choice. */
export const MessageRouting = Schema.Struct({ mode: ModelRouterMode });
export type MessageRouting = typeof MessageRouting.Type;

export class ModelRouterError extends Schema.TaggedError<ModelRouterError>()("ModelRouterError", {
  message: Schema.String,
}) {}
