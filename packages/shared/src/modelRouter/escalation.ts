import type { ModelRouterSettings, TaskCategory, TaskClassification } from "@t3tools/contracts";

export interface EscalationSignals {
  readonly failedTestRuns: number;
  readonly unresolvedAttempts: number;
  readonly filesModified: number;
  readonly newCategories: ReadonlyArray<TaskCategory>;
  readonly contextTokens: number;
  readonly modelContextWindow: number | null;
}

const RISK_CATEGORIES: ReadonlyArray<TaskCategory> = [
  "security-sensitive",
  "production-critical",
  "financial-math",
  "database-migration",
];

export interface EscalationDecision {
  readonly escalate: boolean;
  readonly reasons: ReadonlyArray<string>;
  /** The classification to route again with. */
  readonly classification: TaskClassification;
}

export function decideEscalation(
  current: TaskClassification,
  signals: EscalationSignals,
  settings: Pick<ModelRouterSettings, "escalation">,
): EscalationDecision {
  if (!settings.escalation.enabled)
    return { escalate: false, reasons: [], classification: current };
  const reasons: string[] = [];
  let complexity = current.complexity;
  let risk = current.risk;
  const categories = new Set(current.categories);
  if (signals.failedTestRuns >= settings.escalation.failedTestThreshold) {
    reasons.push(`tests failed ${signals.failedTestRuns} times`);
    complexity += 15;
  }
  if (signals.unresolvedAttempts >= 2) {
    reasons.push("the bug is still unresolved");
    complexity += 15;
    categories.add("complex-debugging");
  }
  if (signals.filesModified >= 8) {
    reasons.push("the change now spans many files");
    complexity += 10;
  }
  const discovered = signals.newCategories.filter((c) => !current.categories.includes(c));
  if (discovered.length > 0) {
    reasons.push(`the task grew into ${discovered.join(", ")}`);
    for (const c of discovered) categories.add(c);
    complexity += 10;
    if (discovered.some((c) => RISK_CATEGORIES.includes(c))) risk = Math.max(risk, 80);
  }
  if (
    signals.modelContextWindow !== null &&
    signals.contextTokens > signals.modelContextWindow * 0.85
  ) {
    reasons.push("context is nearly full");
  }
  const classification: TaskClassification = {
    ...current,
    categories: [...categories],
    complexity: Math.min(100, complexity),
    risk: Math.min(100, risk),
    estimatedContextTokens: Math.max(current.estimatedContextTokens, signals.contextTokens),
  };
  return { escalate: reasons.length > 0, reasons, classification };
}
