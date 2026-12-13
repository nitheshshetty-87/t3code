import type { ModelRouterMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { setModelRouterMode, useModelRouterMode } from "../../modelRouterMode";

/**
 * Auto routing choices for the model picker. "Manual" keeps the model picked below; an Auto mode
 * has the server choose the model and reasoning effort for each message.
 */
export function ModelRouterModeControl({ className }: { readonly className?: string }) {
  const gt = useGT();
  const mode = useModelRouterMode();
  const options: ReadonlyArray<{
    readonly value: ModelRouterMode | null;
    readonly label: string;
    readonly hint: string;
  }> = [
    { value: null, label: gt`Manual`, hint: gt`Use the model chosen below` },
    { value: "economy", label: gt`Auto Economy`, hint: gt`Efficient and local models first` },
    { value: "balanced", label: gt`Auto Balanced`, hint: gt`Best fit for each task` },
    { value: "quality", label: gt`Auto Quality`, hint: gt`Strongest suitable model` },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={gt`Automatic model routing`}
      className={cn("flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1.5", className)}
    >
      <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      {options.map((option) => (
        <button
          key={option.label}
          type="button"
          role="radio"
          aria-checked={mode === option.value}
          aria-label={`${option.label}: ${option.hint}`}
          className={cn(
            "whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs transition-colors",
            mode === option.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
          onClick={() => setModelRouterMode(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
