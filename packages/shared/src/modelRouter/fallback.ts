import type { ModelRouterSettings, RoutingFailureKind } from "@t3tools/contracts";
import { routeTask, type RouteInput, type RouteResult } from "./route.ts";

export function classifyFailure(message: string): RoutingFailureKind {
  const text = message.toLowerCase();
  if (/usage limit|quota|exceeded your|out of (credits|usage)|billing/.test(text))
    return "usage-limit";
  if (/rate.?limit|429|too many requests|throttl/.test(text)) return "rate-limit";
  if (/context (window|length)|maximum context|too many tokens|prompt is too long/.test(text))
    return "context-window";
  if (
    /unauthori[sz]ed|401|403|not signed in|authentication|invalid (api )?key|login required/.test(
      text,
    )
  )
    return "auth";
  if (/model.*(not found|unavailable|deprecated|does not exist)|unknown model/.test(text))
    return "model-unavailable";
  if (
    /503|502|504|econnrefused|enotfound|timed? ?out|overloaded|outage|unavailable|socket hang up/.test(
      text,
    )
  )
    return "provider-outage";
  return "execution";
}

export interface BreakerEntry {
  readonly consecutiveFailures: number;
  readonly openUntil: number;
  readonly lastKind: RoutingFailureKind;
}
export type BreakerState = ReadonlyMap<string, BreakerEntry>;
export const emptyBreaker: BreakerState = new Map();

/**
 * Hard failures (limit, auth, missing model, outage) open the circuit at once. Soft ones need
 * `breakerThreshold` in a row. A context-window failure says nothing about the model's health.
 */
export function recordFailure(
  state: BreakerState,
  key: string,
  kind: RoutingFailureKind,
  nowMs: number,
  settings: Pick<ModelRouterSettings, "fallback">,
  resetsAtMs?: number,
): BreakerState {
  if (kind === "context-window") return state;
  const previous = state.get(key);
  const failures = (previous?.consecutiveFailures ?? 0) + 1;
  const hard = kind !== "execution" && kind !== "rate-limit";
  const open = hard || failures >= settings.fallback.breakerThreshold;
  const cooldown = settings.fallback.cooldownSeconds * 1000;
  const until = open
    ? Math.max(nowMs + cooldown, kind === "usage-limit" && resetsAtMs ? resetsAtMs : 0)
    : (previous?.openUntil ?? 0);
  const next = new Map(state);
  next.set(key, { consecutiveFailures: failures, openUntil: until, lastKind: kind });
  return next;
}

export function recordSuccess(state: BreakerState, key: string): BreakerState {
  if (!state.has(key)) return state;
  const next = new Map(state);
  next.delete(key);
  return next;
}

export function openKeys(state: BreakerState, nowMs: number): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const [key, entry] of state) if (entry.openUntil > nowMs) keys.add(key);
  return keys;
}

export type FallbackPlan =
  | {
      readonly kind: "retry";
      readonly route: Extract<RouteResult, { kind: "selected" }>;
      readonly attempt: number;
    }
  | { readonly kind: "stop"; readonly reason: string };

/**
 * Picks the next model after a failure. Bounded by `maxAttempts`, never revisits a model, and
 * inherits the router's strength floor so a critical task is not handed to a weak model.
 */
export function planFallback(input: {
  readonly route: RouteInput;
  readonly attempted: ReadonlyArray<string>;
  readonly kind: RoutingFailureKind;
  readonly breaker: BreakerState;
  readonly nowMs: number;
  /** Set once a tool operation has run in this turn; handoff then needs the checkpoint rules. */
  readonly unresolvedToolOperation?: boolean;
}): FallbackPlan {
  const { settings } = input.route;
  if (!settings.fallback.enabled) return { kind: "stop", reason: "Fallback is turned off." };
  if (input.unresolvedToolOperation)
    return { kind: "stop", reason: "A tool operation is still unresolved; switching is unsafe." };
  if (input.attempted.length >= settings.fallback.maxAttempts)
    return {
      kind: "stop",
      reason: `Reached the limit of ${settings.fallback.maxAttempts} attempts.`,
    };
  const excluded = new Set([...openKeys(input.breaker, input.nowMs), ...input.attempted]);
  const result = routeTask({ ...input.route, excludedKeys: excluded });
  if (result.kind === "no-eligible-model") return { kind: "stop", reason: result.reason };
  return { kind: "retry", route: result, attempt: input.attempted.length + 1 };
}
