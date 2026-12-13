export type SandboxMode = "supervised" | "auto-edit" | "full-access";
const PERMISSIVENESS: Record<SandboxMode, number> = {
  supervised: 0,
  "auto-edit": 1,
  "full-access": 2,
};

export interface HandoffPacket {
  readonly originalRequest: string;
  readonly conversationSummary: string;
  readonly workingDirectory: string;
  readonly repositoryContext: ReadonlyArray<string>;
  readonly modifiedFiles: ReadonlyArray<string>;
  readonly plan: ReadonlyArray<string>;
  readonly completed: ReadonlyArray<string>;
  readonly outstanding: ReadonlyArray<string>;
  readonly testResults: ReadonlyArray<string>;
  readonly knownErrors: ReadonlyArray<string>;
  readonly userConstraints: ReadonlyArray<string>;
  readonly permissionMode: SandboxMode;
  /** Idempotency keys of side effects that already ran. The next agent must not repeat them. */
  readonly completedEffects: ReadonlyArray<string>;
}

export function buildHandoffPacket(input: HandoffPacket): HandoffPacket {
  return {
    ...input,
    modifiedFiles: [...new Set(input.modifiedFiles)].sort(),
    completedEffects: [...new Set(input.completedEffects)].sort(),
  };
}

/** A switch is safe only at a checkpoint: no tool call running and no approval waiting. */
export function canSwitchNow(state: {
  readonly openToolOperations: number;
  readonly awaitingApproval: boolean;
  readonly turnRunning: boolean;
}): { readonly ok: boolean; readonly reason: string | null } {
  if (state.openToolOperations > 0) return { ok: false, reason: "a tool operation is unresolved" };
  if (state.awaitingApproval) return { ok: false, reason: "an approval is pending" };
  if (state.turnRunning) return { ok: false, reason: "the turn has not reached a checkpoint" };
  return { ok: true, reason: null };
}

/** Never grants more than the thread already had; falls back to the strictest mode the target offers. */
export function carryPermissionMode(
  current: SandboxMode,
  targetSupported: ReadonlyArray<SandboxMode>,
): SandboxMode {
  if (targetSupported.includes(current)) return current;
  const weaker = targetSupported
    .filter((m) => PERMISSIVENESS[m] < PERMISSIVENESS[current])
    .sort((a, b) => PERMISSIVENESS[b] - PERMISSIVENESS[a]);
  return weaker[0] ?? "supervised";
}

/** Remembers side effects (edits, commands, commits, deploys) so a handoff or retry skips them. */
export class SideEffectLedger {
  readonly #done = new Set<string>();
  static key(kind: string, target: string, payload: string): string {
    return `${kind}:${target}:${payload}`;
  }
  has(key: string): boolean {
    return this.#done.has(key);
  }
  /** Returns true if the effect should run now, false if it already ran. */
  claim(key: string): boolean {
    if (this.#done.has(key)) return false;
    this.#done.add(key);
    return true;
  }
  snapshot(): ReadonlyArray<string> {
    return [...this.#done].sort();
  }
}

export function renderHandoffPrompt(packet: HandoffPacket): string {
  const list = (title: string, items: ReadonlyArray<string>) =>
    items.length > 0 ? `${title}:\n${items.map((i) => `- ${i}`).join("\n")}\n` : "";
  return [
    "You are continuing work started by another agent. Do not redo completed work.",
    `Original request: ${packet.originalRequest}`,
    `Summary: ${packet.conversationSummary}`,
    `Working directory: ${packet.workingDirectory}`,
    list("Repository context", packet.repositoryContext),
    list("Modified files", packet.modifiedFiles),
    list("Plan", packet.plan),
    list("Completed", packet.completed),
    list("Outstanding", packet.outstanding),
    list("Test results", packet.testResults),
    list("Known errors", packet.knownErrors),
    list("User constraints", packet.userConstraints),
    list("Already executed (do not repeat)", packet.completedEffects),
    `Permission mode: ${packet.permissionMode} (unchanged).`,
  ]
    .filter(Boolean)
    .join("\n");
}
