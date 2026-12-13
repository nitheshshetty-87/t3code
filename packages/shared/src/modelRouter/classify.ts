import type { TaskCategory, TaskClassification } from "@t3tools/contracts";

export interface ClassifyInput {
  readonly prompt: string;
  /** Count of earlier turns in the thread; long threads usually mean harder work. */
  readonly priorTurns?: number;
  readonly attachedImages?: number;
  readonly filesInContext?: number;
  /** Files changed so far in this thread. */
  readonly filesModified?: number;
  readonly failedAttempts?: number;
}

interface Rule {
  readonly category: TaskCategory;
  readonly pattern: RegExp;
  readonly complexity: number;
  readonly risk: number;
}

// Local, deterministic and cheap: no model call, no repository content.
const RULES: ReadonlyArray<Rule> = [
  {
    category: "production-critical",
    pattern:
      /\b(production|prod\b|live (trad|deploy)|deploy(ment)?|rollout|hotfix|incident|outage|rollback|release)\b/i,
    complexity: 55,
    risk: 85,
  },
  {
    category: "security-sensitive",
    pattern:
      /\b(security|auth(entication|orization)?|oauth|jwt|csrf|xss|sql injection|vulnerab|encrypt|decrypt|secret|credential|password|token|permission|sandbox)\b/i,
    complexity: 55,
    risk: 80,
  },
  {
    category: "financial-math",
    pattern:
      /\b(financial|pricing|price calc|interest|pnl|p&l|position siz|risk manage|options?\b|greeks|black-scholes|margin|backtest|portfolio|trading|broker|order (book|execution)|slippage)\b/i,
    complexity: 65,
    risk: 75,
  },
  {
    category: "database-migration",
    pattern: /\b(migrat(e|ion)|schema change|alter table|backfill|data integrity)\b/i,
    complexity: 60,
    risk: 70,
  },
  {
    category: "architecture",
    pattern:
      /\b(architect|system design|redesign|design (a|the) (system|service)|monorepo|microservice|scal(e|ing|ability)|trade-?offs?)\b/i,
    complexity: 80,
    risk: 45,
  },
  {
    category: "complex-debugging",
    pattern:
      /\b(race condition|deadlock|concurren|memory leak|heisenbug|intermittent|flaky|segfault|root cause|stack trace|can'?t (figure|reproduce)|still (fails|failing|broken))\b/i,
    complexity: 75,
    risk: 40,
  },
  {
    category: "multi-file-refactor",
    pattern:
      /\b(refactor|rename across|restructure|extract (into|to) (a )?(module|package|service)|across (the )?(codebase|repo|files)|multi-?file)\b/i,
    complexity: 65,
    risk: 40,
  },
  {
    category: "backend",
    pattern:
      /\b(api|endpoint|server|backend|database|query|websocket|queue|cache|middleware|rpc|service)\b/i,
    complexity: 45,
    risk: 30,
  },
  {
    category: "test-generation",
    pattern: /\b(write|add|generate)\b.*\b(tests?|specs?|unit tests?|coverage)\b|\bunit tests?\b/i,
    complexity: 30,
    risk: 10,
  },
  {
    category: "code-review",
    pattern:
      /\b(review|audit|critique)\b.*\b(code|pr|pull request|diff|changes)\b|\bcode review\b/i,
    complexity: 45,
    risk: 25,
  },
  {
    category: "bug-fix",
    pattern:
      /\b(bug|fix|broken|crash(es)?|error|exception|regression|doesn'?t work|not working|fails?)\b/i,
    complexity: 40,
    risk: 25,
  },
  {
    category: "ui-styling",
    pattern:
      /\b(css|style|styling|color|colour|padding|margin|layout|button|dark mode|theme|icon|font|animation|responsive|dashboard|chart|ui\b|ux\b)\b/i,
    complexity: 20,
    risk: 8,
  },
  {
    category: "documentation",
    pattern:
      /\b(docs?|documentation|readme|comment(s)?|changelog|docstring|jsdoc|explain in (the )?docs)\b/i,
    complexity: 12,
    risk: 3,
  },
  {
    category: "routine-feature",
    pattern: /\b(add|implement|create|build|support|introduce|new feature)\b/i,
    complexity: 40,
    risk: 20,
  },
  {
    category: "simple-question",
    pattern: /^\s*(what|why|how|where|when|which|can|does|is|are|explain)\b[^\n]{0,200}\??\s*$/i,
    complexity: 10,
    risk: 2,
  },
];

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

export function classifyTask(input: ClassifyInput): TaskClassification {
  const text = input.prompt;
  const matched = RULES.filter((rule) => rule.pattern.test(text));
  const categories: TaskCategory[] = matched.map((rule) => rule.category);
  if (categories.length === 0) categories.push("routine-feature");

  // Strongest signal wins; extra categories add a smaller increment so scope growth is felt.
  const complexities = matched.map((rule) => rule.complexity).sort((a, b) => b - a);
  const risks = matched.map((rule) => rule.risk).sort((a, b) => b - a);
  let complexity = complexities[0] ?? 35;
  let risk = risks[0] ?? 15;
  complexity += Math.min(15, (complexities.length - 1) * 4);
  risk += Math.min(10, (risks.length - 1) * 3);

  // A short prompt with a question mark is rarely hard; a long one usually carries more constraints.
  const length = text.length;
  if (length > 1500) complexity += 10;
  else if (length > 600) complexity += 5;
  else if (length < 80 && categories.includes("simple-question")) complexity -= 5;
  complexity += Math.min(10, input.filesModified ?? 0);
  complexity += Math.min(8, (input.priorTurns ?? 0) / 4);
  complexity += Math.min(20, (input.failedAttempts ?? 0) * 10);
  if ((input.filesInContext ?? 0) > 8) complexity += 5;

  const estimatedContextTokens = Math.round(
    length / 4 + (input.filesInContext ?? 0) * 1500 + (input.priorTurns ?? 0) * 600,
  );

  return {
    categories,
    complexity: clamp(complexity),
    risk: clamp(risk),
    needsTools: !(categories.length === 1 && categories[0] === "simple-question"),
    needsVision: (input.attachedImages ?? 0) > 0,
    estimatedContextTokens,
  };
}
