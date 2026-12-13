import {
  DEFAULT_MODEL_ROUTER_SETTINGS,
  ModelRouterError,
  type ModelRouterOverview,
  type MessageRouting,
  type ModelRouterMode,
  type ModelSelection,
  type OrchestrationV2Command,
  type RoutingDecision,
  RoutingHistoryEntry,
} from "@t3tools/contracts";
import { classifyTask } from "@t3tools/shared/modelRouter/classify";
import {
  type BreakerState,
  emptyBreaker,
  openKeys,
  recordFailure,
  recordSuccess,
} from "@t3tools/shared/modelRouter/fallback";
import { EFFORT_LEVELS, buildModelRegistry } from "@t3tools/shared/modelRouter/registry";
import { profileForProject, resolveMode, routeTask } from "@t3tools/shared/modelRouter/route";
import { historyStatsFrom, summarizeHistory } from "@t3tools/shared/modelRouter/stats";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

type DispatchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

const HISTORY_FILE = "model-router-history.jsonl";
const EntryJson = Schema.fromJsonString(RoutingHistoryEntry);
const decodeEntry = Schema.decodeUnknownOption(EntryJson);
const encodeEntry = Schema.encodeSync(EntryJson);

export class ModelRouter extends Context.Service<
  ModelRouter,
  {
    /**
     * Replaces `modelSelection` on a routed message. Retries of one command get the same answer,
     * since the orchestrator compares a retry's payload with the first.
     */
    readonly resolveCommand: <C extends OrchestrationV2Command>(
      command: C,
    ) => Effect.Effect<C, ModelRouterError>;
    /** The model for a new thread's first message. Falls back to `modelSelection` when routing is off. */
    readonly resolveLaunch: (input: {
      readonly commandId: string;
      readonly messageId?: string | undefined;
      readonly projectId: string;
      readonly text: string;
      readonly imageCount: number;
      readonly modelSelection: ModelSelection;
      readonly routing: MessageRouting;
    }) => Effect.Effect<ModelSelection, ModelRouterError>;
    readonly overview: Effect.Effect<ModelRouterOverview, ModelRouterError>;
    readonly clearHistory: Effect.Effect<void, ModelRouterError>;
  }
>()("t3/modelRouter/ModelRouterService/ModelRouter") {}

export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const historyPath = path.join(config.stateDir, HISTORY_FILE);

  const entries = yield* Ref.make<ReadonlyArray<RoutingHistoryEntry>>([]);
  const breaker = yield* Ref.make<BreakerState>(emptyBreaker);
  // commandId → resolved selection, so a retried command is byte-identical.
  const resolved = yield* Ref.make<ReadonlyMap<string, DispatchCommand["modelSelection"]>>(
    new Map(),
  );
  // message id → history entry id, to settle the outcome when the run ends.
  const pendingByMessage = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const persistAll = (list: ReadonlyArray<RoutingHistoryEntry>) =>
    fs
      .writeFileString(
        historyPath,
        list.map((e) => encodeEntry(e)).join("\n") + (list.length ? "\n" : ""),
      )
      .pipe(Effect.ignore);

  // Local only: this file is never read by telemetry or sent anywhere.
  yield* fs.readFileString(historyPath).pipe(
    Effect.map((text) =>
      text.split("\n").flatMap((line) => {
        const entry = line.trim() ? decodeEntry(line) : Option.none();
        return Option.isSome(entry) ? [entry.value] : [];
      }),
    ),
    Effect.flatMap((loaded) => Ref.set(entries, loaded)),
    Effect.ignore,
  );

  const record = Effect.fn("ModelRouter.record")(function* (
    entry: RoutingHistoryEntry,
    limit: number,
  ) {
    const next = yield* Ref.updateAndGet(entries, (list) =>
      [...list, entry].slice(-Math.max(50, limit)),
    );
    yield* fs
      .writeFileString(historyPath, `${encodeEntry(entry)}\n`, { flag: "a" })
      .pipe(Effect.ignore);
    if (next.length >= limit) yield* persistAll(next);
  });

  const update = Effect.fn("ModelRouter.update")(function* (
    id: string,
    patch: Partial<RoutingHistoryEntry>,
  ) {
    const next = yield* Ref.updateAndGet(entries, (list) =>
      list.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    );
    yield* persistAll(next);
  });

  // Settle outcomes from run events and feed the circuit breaker.
  yield* forkParked(
    Stream.runForEach(
      orchestrator.streamDomainEvents.pipe(Stream.catch(() => Stream.empty)),
      Effect.fn("ModelRouter.onEvent")(function* (event) {
        if (event.type !== "run.updated") return;
        const run = event.payload;
        const outcome =
          run.status === "completed"
            ? "success"
            : run.status === "failed"
              ? "failure"
              : run.status === "cancelled" || run.status === "interrupted"
                ? "cancelled"
                : null;
        if (outcome === null) return;
        const entryId = (yield* Ref.get(pendingByMessage)).get(run.userMessageId);
        if (entryId === undefined) return;
        yield* Ref.update(pendingByMessage, (m) => {
          const copy = new Map(m);
          copy.delete(run.userMessageId);
          return copy;
        });
        const durationMs =
          run.startedAt && run.completedAt
            ? DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt)
            : undefined;
        yield* update(entryId, { outcome, ...(durationMs !== undefined ? { durationMs } : {}) });
        const key = `${run.modelSelection.instanceId}/${run.modelSelection.model}`;
        const settings = yield* settingsService.getSettings.pipe(Effect.option);
        if (settings._tag === "None") return;
        const now = yield* Clock.currentTimeMillis;
        if (outcome === "failure")
          yield* Ref.update(breaker, (b) =>
            recordFailure(b, key, "execution", now, settings.value.modelRouter),
          );
        else if (outcome === "success") yield* Ref.update(breaker, (b) => recordSuccess(b, key));
      }),
    ),
  );

  interface SelectInput {
    readonly commandId: string;
    readonly messageId?: string | undefined;
    readonly threadId?: DispatchCommand["threadId"] | undefined;
    readonly projectId?: string | undefined;
    readonly text: string;
    readonly imageCount: number;
    readonly current?: ModelSelection | undefined;
    readonly mode: ModelRouterMode;
  }

  /** The selection to use for a routed message, or undefined to keep the client's own. */
  const select = Effect.fn("ModelRouter.select")(function* (input: SelectInput) {
    const cache = yield* Ref.get(resolved);
    if (cache.has(input.commandId)) return cache.get(input.commandId);
    const settings = (yield* settingsService.getSettings.pipe(
      Effect.mapError(
        (cause) => new ModelRouterError({ message: `Could not read settings: ${cause.message}` }),
      ),
    )).modelRouter;
    // Router off: keep whatever the client sent.
    if (!settings.enabled) return undefined;
    const thread =
      input.threadId === undefined
        ? undefined
        : yield* threads.getThreadRecords(input.threadId, []).pipe(
            Effect.map((r) => r.thread),
            Effect.option,
            Effect.map((o) => (o._tag === "Some" ? o.value : undefined)),
          );
    const projectId = input.projectId ?? thread?.projectId;
    const current = input.current ?? thread?.modelSelection;
    const profile = profileForProject(settings, projectId);
    const mode = resolveMode(input.mode, settings, profile?.profile);
    const registry = buildModelRegistry(yield* providers.getProviders, settings);
    const now = yield* Clock.currentTimeMillis;
    const classification = classifyTask({
      prompt: input.text,
      attachedImages: input.imageCount,
    });
    const history = yield* Ref.get(entries);
    const result = routeTask({
      mode,
      classification,
      registry,
      settings,
      profile: profile?.profile ?? null,
      profileId: profile?.id ?? null,
      excludedKeys: openKeys(yield* Ref.get(breaker), now),
      currentKey: current ? `${current.instanceId}/${current.model}` : null,
      history: historyStatsFrom(history),
    });
    if (result.kind === "no-eligible-model") {
      // A critical task is never quietly handed to something unsuitable.
      return yield* new ModelRouterError({ message: result.reason });
    }
    const decision = result.decision;
    const chosen = registry.find(
      (m) => m.instanceId === decision.instanceId && m.model === decision.model,
    );
    const effortId = chosen?.efforts.find((e) => EFFORT_LEVELS[e.level] === decision.effort)?.id;
    const modelSelection: ModelSelection = {
      instanceId: decision.instanceId as ModelSelection["instanceId"],
      model: decision.model,
      ...(chosen?.effortOptionId && effortId
        ? { options: [{ id: chosen.effortOptionId, value: effortId }] }
        : {}),
    };
    const entryId = input.commandId;
    yield* record(
      {
        id: entryId,
        at: DateTime.formatIso(DateTime.makeUnsafe(now)) as RoutingHistoryEntry["at"],
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(projectId ? { projectId } : {}),
        decision: decision as RoutingDecision,
        outcome: "pending",
      },
      settings.historyLimit ?? DEFAULT_MODEL_ROUTER_SETTINGS.historyLimit,
    );
    if (input.messageId) {
      yield* Ref.update(pendingByMessage, (m) => new Map(m).set(input.messageId!, entryId));
    }
    yield* Ref.update(resolved, (m) => {
      const copy = new Map(m).set(input.commandId, modelSelection);
      if (copy.size > 500) copy.delete(copy.keys().next().value as string);
      return copy;
    });
    return modelSelection;
  });

  const resolveCommand = Effect.fn("ModelRouter.resolveCommand")(function* <
    C extends OrchestrationV2Command,
  >(command: C) {
    if (command.type !== "message.dispatch") return command;
    const { routing, ...rest } = command as DispatchCommand;
    if (routing === undefined) return command;
    const modelSelection = yield* select({
      commandId: command.commandId,
      messageId: command.messageId,
      threadId: command.threadId,
      text: command.text,
      imageCount: command.attachments.filter((a) => a.type === "image").length,
      current: command.modelSelection,
      mode: routing.mode,
    });
    return { ...rest, ...(modelSelection ? { modelSelection } : {}) } as unknown as C;
  });

  const resolveLaunch = Effect.fn("ModelRouter.resolveLaunch")(function* (input: {
    readonly commandId: string;
    readonly messageId?: string | undefined;
    readonly projectId: string;
    readonly text: string;
    readonly imageCount: number;
    readonly modelSelection: ModelSelection;
    readonly routing: MessageRouting;
  }) {
    const picked = yield* select({
      commandId: input.commandId,
      messageId: input.messageId,
      projectId: input.projectId,
      text: input.text,
      imageCount: input.imageCount,
      current: input.modelSelection,
      mode: input.routing.mode,
    });
    return picked ?? input.modelSelection;
  });

  const overview = Effect.gen(function* () {
    const settings = (yield* settingsService.getSettings).modelRouter;
    const registry = buildModelRegistry(yield* providers.getProviders, settings);
    const nowMs = yield* Clock.currentTimeMillis;
    const open = yield* Ref.get(breaker);
    const list = yield* Ref.get(entries);
    return {
      models: registry.map((m) => ({
        key: m.key,
        instanceId: m.instanceId,
        providerLabel: m.providerLabel,
        model: m.model,
        name: m.name,
        available: m.available,
        unavailableReason: m.unavailableReason,
        billing: m.billing,
        coding: m.coding,
        reasoning: m.reasoning,
        latencyMs: m.latencyMs,
        costTier: m.costTier,
        enabled: m.enabled,
        efforts: m.efforts.map((e) => e.id),
        usedPercent: m.usedPercent,
        circuitOpenUntil:
          (open.get(m.key)?.openUntil ?? 0) > nowMs
            ? (DateTime.formatIso(
                DateTime.makeUnsafe(open.get(m.key)!.openUntil),
              ) as RoutingHistoryEntry["at"])
            : null,
        ratingSource: m.ratingSource,
      })),
      history: list.slice(-200).reverse(),
      summary: summarizeHistory(list),
    } satisfies ModelRouterOverview;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ModelRouterError({ message: `Could not build router overview: ${String(cause)}` }),
    ),
  );

  const clearHistory = Ref.set(entries, []).pipe(
    Effect.andThen(persistAll([])),
    Effect.mapError((cause) => new ModelRouterError({ message: String(cause) })),
  );

  return ModelRouter.of({
    resolveCommand,
    resolveLaunch,
    overview,
    clearHistory,
  });
});

export const layer = Layer.effect(ModelRouter, make);
