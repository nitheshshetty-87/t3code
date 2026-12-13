import {
  AuthSettingsWriteScope,
  DEFAULT_MODEL_ROUTER_SETTINGS,
  TRADING_EXAMPLE_PROFILE,
  type EnvironmentId,
  type ModelRouterMode,
  type ModelRouterModelView,
  type ModelRouterSettings,
  type RoutingEffort,
  type RoutingHistoryEntry,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

const EFFORTS: ReadonlyArray<RoutingEffort> = ["none", "low", "medium", "high", "max"];
const WEIGHT_KEYS = [
  "suitability",
  "coding",
  "reasoning",
  "usage",
  "cost",
  "latency",
  "preference",
  "history",
] as const;
const MODES: ReadonlyArray<ModelRouterMode> = ["economy", "balanced", "quality"];

/** Settings → Model router: automatic model and reasoning-effort selection for this environment. */
export function ModelRouterSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection title={gt`Model router`}>{null}</SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <RouterSections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function RouterSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const formatRate = useFormatRate();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const router = settings?.modelRouter ?? DEFAULT_MODEL_ROUTER_SETTINGS;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const save = useAtomCommand(serverEnvironment.updateSettings);
  const overview = useEnvironmentQuery(
    serverEnvironment.modelRouterOverview({ environmentId, input: {} }),
    useMessages(),
  );
  const clearHistory = useAtomCommand(serverEnvironment.clearModelRouterHistory);
  const [csv, setCsv] = useState<{ preferred: string; excluded: string } | null>(null);
  const update = (patch: Partial<ModelRouterSettings>) =>
    void save({ environmentId, input: { patch: { modelRouter: { ...router, ...patch } } } });

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Automatic routing`}>
        <SettingsRow
          title={gt`Enable the model router`}
          description={gt`When off, Auto modes use the model you picked. Manual selection always works.`}
          control={
            <Switch
              checked={router.enabled}
              disabled={!canWrite}
              onCheckedChange={(enabled) => update({ enabled })}
              aria-label={gt`Enable the model router`}
            />
          }
        />
        <SettingsRow
          title={gt`Default mode`}
          description={gt`Used for projects without their own profile.`}
          control={
            <Select
              value={router.defaultMode}
              items={{
                economy: gt`Auto Economy`,
                balanced: gt`Auto Balanced`,
                quality: gt`Auto Quality`,
              }}
              onValueChange={(value) => value && update({ defaultMode: value as ModelRouterMode })}
            >
              <SelectTrigger size="sm" className="w-40" aria-label={gt`Default mode`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {MODES.map((mode) => (
                  <SelectItem hideIndicator key={mode} value={mode}>
                    {mode === "economy"
                      ? gt`Auto Economy`
                      : mode === "balanced"
                        ? gt`Auto Balanced`
                        : gt`Auto Quality`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Maximum reasoning effort`}
          description={gt`The router never asks a model for more than this.`}
          control={
            <Select
              value={router.maxReasoningEffort}
              items={Object.fromEntries(EFFORTS.map((e) => [e, e]))}
              onValueChange={(value) =>
                value && update({ maxReasoningEffort: value as RoutingEffort })
              }
            >
              <SelectTrigger size="sm" className="w-32" aria-label={gt`Maximum reasoning effort`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {EFFORTS.map((effort) => (
                  <SelectItem hideIndicator key={effort} value={effort}>
                    {effort}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Providers and billing`}>
        <SettingsRow
          title={gt`Prefer subscription usage`}
          description={gt`Models on a signed-in subscription or local models rank above metered ones.`}
          control={
            <Switch
              checked={router.preferSubscription}
              disabled={!canWrite}
              onCheckedChange={(preferSubscription) => update({ preferSubscription })}
              aria-label={gt`Prefer subscription usage`}
            />
          }
        />
        <SettingsRow
          title={gt`Allow paid API usage`}
          description={gt`Off by default: the router never picks a provider authenticated with an API key unless you allow it.`}
          control={
            <Switch
              checked={router.allowPaidApi}
              disabled={!canWrite}
              onCheckedChange={(allowPaidApi) => update({ allowPaidApi })}
              aria-label={gt`Allow paid API usage`}
            />
          }
        />
        <SettingsRow
          title={gt`Use local models`}
          control={
            <Switch
              checked={router.allowLocalModels}
              disabled={!canWrite}
              onCheckedChange={(allowLocalModels) => update({ allowLocalModels })}
              aria-label={gt`Use local models`}
            />
          }
        />
        <SettingsRow
          title={gt`Preferred providers`}
          description={gt`Provider instance IDs, comma separated.`}
          control={
            <Input
              className="w-64"
              defaultValue={router.preferredProviders.join(", ")}
              disabled={!canWrite}
              onBlur={(event) => {
                setCsv((c) => ({ preferred: event.target.value, excluded: c?.excluded ?? "" }));
                update({ preferredProviders: splitCsv(event.target.value) });
              }}
              aria-label={gt`Preferred providers`}
            />
          }
        />
        <SettingsRow
          title={gt`Excluded providers`}
          description={csv ? undefined : gt`Never used for automatic routing.`}
          control={
            <Input
              className="w-64"
              defaultValue={router.excludedProviders.join(", ")}
              disabled={!canWrite}
              onBlur={(event) => update({ excludedProviders: splitCsv(event.target.value) })}
              aria-label={gt`Excluded providers`}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Fallback`}>
        <SettingsRow
          title={gt`Fall back automatically`}
          description={gt`After a limit, outage or auth failure, the next suitable model is used for later turns. A critical task is never handed to a weaker one.`}
          control={
            <Switch
              checked={router.fallback.enabled}
              disabled={!canWrite}
              onCheckedChange={(enabled) => update({ fallback: { ...router.fallback, enabled } })}
              aria-label={gt`Fall back automatically`}
            />
          }
        />
        <NumberRow
          title={gt`Attempts per turn`}
          value={router.fallback.maxAttempts}
          min={1}
          max={8}
          disabled={!canWrite}
          onCommit={(maxAttempts) => update({ fallback: { ...router.fallback, maxAttempts } })}
        />
        <NumberRow
          title={gt`Cooldown (seconds)`}
          value={router.fallback.cooldownSeconds}
          min={10}
          max={86_400}
          disabled={!canWrite}
          onCommit={(cooldownSeconds) =>
            update({ fallback: { ...router.fallback, cooldownSeconds } })
          }
        />
        <NumberRow
          title={gt`Failures before a model is paused`}
          value={router.fallback.breakerThreshold}
          min={1}
          max={10}
          disabled={!canWrite}
          onCommit={(breakerThreshold) =>
            update({ fallback: { ...router.fallback, breakerThreshold } })
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Escalation and review`}>
        <SettingsRow
          title={gt`Escalate automatically`}
          description={gt`Route to a stronger model when tests keep failing, a bug resists, or the task turns out to be risky.`}
          control={
            <Switch
              checked={router.escalation.enabled}
              disabled={!canWrite}
              onCheckedChange={(enabled) =>
                update({ escalation: { ...router.escalation, enabled } })
              }
              aria-label={gt`Escalate automatically`}
            />
          }
        />
        <NumberRow
          title={gt`Failed test runs before escalating`}
          value={router.escalation.failedTestThreshold}
          min={1}
          max={10}
          disabled={!canWrite}
          onCommit={(failedTestThreshold) =>
            update({ escalation: { ...router.escalation, failedTestThreshold } })
          }
        />
        <SettingsRow
          title={gt`Second-model review`}
          description={gt`Flags work for review by a stronger model.`}
          control={
            <Select
              value={router.escalation.secondaryReview}
              items={{ off: gt`Off`, "high-risk": gt`High-risk changes`, always: gt`Always` }}
              onValueChange={(value) =>
                value &&
                update({
                  escalation: {
                    ...router.escalation,
                    secondaryReview: value as ModelRouterSettings["escalation"]["secondaryReview"],
                  },
                })
              }
            >
              <SelectTrigger size="sm" className="w-44" aria-label={gt`Second-model review`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem hideIndicator value="off">{gt`Off`}</SelectItem>
                <SelectItem hideIndicator value="high-risk">{gt`High-risk changes`}</SelectItem>
                <SelectItem hideIndicator value="always">{gt`Always`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Scoring weights`}>
        {MODES.map((mode) => (
          <SettingsRow
            key={mode}
            title={
              mode === "economy"
                ? gt`Auto Economy`
                : mode === "balanced"
                  ? gt`Auto Balanced`
                  : gt`Auto Quality`
            }
            description={WEIGHT_KEYS.map(
              (k) => `${k} ${router.weights[mode]?.[k] ?? "default"}`,
            ).join(" · ")}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={!canWrite || router.weights[mode] === undefined}
                onClick={() => update({ weights: { ...router.weights, [mode]: undefined } })}
              >
                {gt`Reset`}
              </Button>
            }
          />
        ))}
        <SettingsRow
          title={gt`Edit weights`}
          description={gt`Weights live in the environment's settings.json under modelRouter.weights as partial overrides, for example {"economy": {"cost": 0.4}}.`}
        />
      </SettingsSection>

      <SettingsSection title={gt`Project profiles`}>
        <SettingsRow
          title={gt`Trading & financial systems`}
          description={gt`Efficient models for UI and docs; strong models plus review for execution, brokers, risk, backtesting and data integrity. Never trades or deploys on its own. Bind it to a project by ID in settings.json under modelRouter.projectProfiles.`}
          control={
            router.profiles["trading"] === undefined ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canWrite}
                onClick={() =>
                  update({ profiles: { ...router.profiles, trading: TRADING_EXAMPLE_PROFILE } })
                }
              >
                {gt`Add profile`}
              </Button>
            ) : (
              <Badge variant="success">{gt`Added`}</Badge>
            )
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Models`}>
        {overview.data === null ? (
          <SettingsRow title={overview.error ?? gt`Loading…`} />
        ) : (
          overview.data.models.map((model) => (
            <ModelRow
              key={model.key}
              model={model}
              disabled={!canWrite}
              onToggle={(enabled) =>
                update({
                  modelOverrides: {
                    ...router.modelOverrides,
                    [model.key]: { ...router.modelOverrides[model.key], enabled },
                  },
                })
              }
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection title={gt`Routing history`}>
        {overview.data ? (
          <>
            <SettingsRow
              title={gt`Statistics`}
              description={gt`${overview.data.summary.total} routed turns · success ${formatRate(overview.data.summary.successRate)} · fallback ${formatRate(overview.data.summary.fallbackRate)} · escalations ${overview.data.summary.escalations}`}
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => void clearHistory({ environmentId, input: {} })}
                >
                  {gt`Clear history`}
                </Button>
              }
            />
            {overview.data.summary.byModel.slice(0, 8).map((row) => (
              <SettingsRow
                key={row.model}
                title={row.model}
                description={gt`${row.count} turns · success ${formatRate(row.successRate)}${row.costUsd === null ? "" : ` · $${row.costUsd.toFixed(2)}`}`}
              />
            ))}
            {overview.data.history.slice(0, 25).map((entry) => (
              <HistoryRow key={entry.id} entry={entry} />
            ))}
            <SettingsRow
              title={gt`Privacy`}
              description={gt`History stays on this machine and holds no prompts, source code or credentials.`}
            />
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection title={gt`Reset`}>
        <SettingsRow
          title={gt`Reset router settings`}
          description={gt`Restores every router setting to its default.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!canWrite}
              onClick={() =>
                void save({
                  environmentId,
                  input: { patch: { modelRouter: DEFAULT_MODEL_ROUTER_SETTINGS } },
                })
              }
            >
              {gt`Reset to defaults`}
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function useFormatRate() {
  const gt = useGT();
  return (rate: number | null): string =>
    rate === null ? gt`Unknown` : `${Math.round(rate * 100)}%`;
}

function NumberRow(props: {
  readonly title: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly onCommit: (value: number) => void;
}) {
  return (
    <SettingsRow
      title={props.title}
      control={
        <Input
          type="number"
          className="w-24"
          min={props.min}
          max={props.max}
          defaultValue={props.value}
          disabled={props.disabled}
          aria-label={props.title}
          onBlur={(event) => {
            const parsed = Number(event.target.value);
            if (Number.isFinite(parsed))
              props.onCommit(Math.max(props.min, Math.min(props.max, Math.round(parsed))));
          }}
        />
      }
    />
  );
}

function ModelRow(props: {
  readonly model: ModelRouterModelView;
  readonly disabled: boolean;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const { model } = props;
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          {model.name}
          <Badge size="sm" variant={model.available ? "success" : "warning"}>
            {model.available ? gt`Available` : (model.unavailableReason ?? gt`Unavailable`)}
          </Badge>
          {model.circuitOpenUntil ? <Badge size="sm" variant="warning">{gt`Paused`}</Badge> : null}
        </span>
      }
      description={gt`${model.providerLabel} · ${model.billing} · coding ${model.coding} · reasoning ${model.reasoning} · usage ${model.usedPercent === null ? gt`Unknown` : `${Math.round(model.usedPercent)}%`}${model.efforts.length ? ` · ${model.efforts.join("/")}` : ""}`}
      control={
        <Switch
          checked={model.enabled}
          disabled={props.disabled}
          onCheckedChange={props.onToggle}
          aria-label={gt`Use ${model.name} for automatic routing`}
        />
      }
    />
  );
}

function HistoryRow({ entry }: { readonly entry: RoutingHistoryEntry }) {
  const d = entry.decision;
  return (
    <SettingsRow
      title={`${d.model}${d.effort ? ` · ${d.effort}` : ""}`}
      description={`${entry.at.slice(0, 16).replace("T", " ")} · ${d.reason} · ${entry.outcome}${entry.durationMs ? ` · ${Math.round(entry.durationMs / 1000)}s` : ""}`}
    />
  );
}
