# Model Router

The Model Router picks a model and reasoning effort for you, using only the providers and subscriptions you already have connected. It never reads credentials, never calls a provider on its own, and **never moves a task from a subscription to a billable API unless you turn that on**.

## Using it

Open the model picker and choose **Auto Economy**, **Auto Balanced**, or **Auto Quality** above the model list. Pick **Manual** to go back to choosing a model yourself; manual selection is never changed by the router. The choice is stored on the device.

The composer shows the model and effort the router actually used, with a short explanation, and flags any fallback or escalation.

| Mode              | Favors                                                              |
| ----------------- | ------------------------------------------------------------------- |
| **Auto Economy**  | Cheapest eligible model and lowest effort that clears the task bar. |
| **Auto Balanced** | A balance of quality, speed and cost. The default automatic mode.   |
| **Auto Quality**  | The strongest eligible model and higher effort.                     |

## How a task is routed

1. A local classifier labels the prompt (category, complexity, risk). Only these labels are used; the prompt text is not stored or sent to another model.
2. Models that fail a hard requirement are excluded: not signed in, disabled, excluded provider, billable API while paid API is off, or below the rating the task requires.
3. The rest are scored with the mode's weights. The highest score wins, and the router picks the lowest effort that meets the task's bar.
4. If nothing qualifies, the send fails with an explanation instead of silently using a weaker model.

Ratings, effort levels and usage come from what each provider reports. Anything a provider does not report is shown as **Unknown**, never estimated. You can override a model's ratings in **Settings → Model Router**.

## Settings

**Settings → Model Router** controls enabling the router, the default mode, preferred and excluded providers, subscription-first priority, the paid-API toggle (off by default), maximum effort, fallback limits, escalation and secondary review, per-mode weights, per-model enable switches and rating overrides, and per-project profiles. It also shows routing history and statistics, and a reset button.

Project profiles are bound to a project and can raise the required rating, cap effort, or require approval for sensitive work. **Add profile** includes an optional trading/financial example that requires approval for production-critical actions; it is a normal profile you can edit, not tied to any project name, and the router never trades or deploys.

## Privacy

Routing history is stored locally in the server's state directory. It contains the decision (labels, chosen model, outcome), not prompts, source code or credentials. Nothing is reported externally unless you enable it.

## Limits

Fallback and escalation are decided at routing time; the router does not switch models in the middle of a running turn. Handoff and review helpers exist in the engine but are not yet wired into live provider switching. Mobile clients do not yet expose the Auto picker.
