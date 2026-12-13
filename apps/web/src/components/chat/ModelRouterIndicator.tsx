import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { useModelRouterMode } from "../../modelRouterMode";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { cn } from "../../lib/utils";

/**
 * The active Auto mode and, once a message was routed, what it chose for this thread with the
 * reason. Absent while the picker is on Manual, so the picker's own label stays the whole story.
 */
export function ModelRouterIndicator(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const mode = useModelRouterMode();
  const overview = useEnvironmentQuery(
    mode === null || props.threadId === null
      ? null
      : serverEnvironment.modelRouterOverview({ environmentId: props.environmentId, input: {} }),
    useMessages(),
  );
  if (mode === null) return null;
  const modeLabel =
    mode === "economy"
      ? gt`Auto Economy`
      : mode === "quality"
        ? gt`Auto Quality`
        : gt`Auto Balanced`;
  const latest =
    props.threadId === null || overview.data === null
      ? undefined
      : overview.data.history.find((entry) => entry.threadId === props.threadId);
  if (!latest) {
    return (
      <span
        className={cn("max-w-64 truncate text-xs text-muted-foreground", props.className)}
        data-testid="model-router-indicator"
      >
        {modeLabel}
      </span>
    );
  }
  const { decision } = latest;
  const switched = latest.fallbackFrom !== undefined || latest.escalatedFrom !== undefined;
  return (
    <span
      className={cn(
        "max-w-64 truncate text-xs text-muted-foreground",
        switched && "text-warning-foreground",
        props.className,
      )}
      aria-label={decision.reason}
      data-testid="model-router-indicator"
    >
      {modeLabel} → {decision.model}
      {decision.effort ? ` · ${decision.effort}` : ""}
      {latest.fallbackFrom ? ` · ${gt`fallback`}` : ""}
      {latest.escalatedFrom ? ` · ${gt`escalated`}` : ""}
    </span>
  );
}
