import {
  AI_MODEL_ROLE_INFO,
  AI_PROVIDER_NAMES,
  type AiConnectionType,
  type AiModelRole,
} from "../registries/ai-model-roles.js";

/**
 * One wording for a plan's facts (#1183). The app's Billing cards and the
 * marketing site's pricing page both render through these, so a plan reads
 * the same in both places. `null` means unlimited throughout.
 */

const nf = new Intl.NumberFormat();

/** The agent-turn caps (#498): "10/min · 75/day", one-sided when only one
 *  window is set, "Unlimited" when neither is. */
export const formatAgentTurns = (t: {
  perMin: number | null;
  perDay: number | null;
}): string => {
  const parts = [
    t.perMin !== null ? `${nf.format(t.perMin)}/min` : null,
    t.perDay !== null ? `${nf.format(t.perDay)}/day` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" · ") : "Unlimited";
};

/** The seat cap (#584): "Up to 5 seats" / "Up to 1 seat" / "Unlimited". */
export const formatSeats = (maxSeats: number | null): string =>
  maxSeats === null
    ? "Unlimited"
    : `Up to ${nf.format(maxSeats)} seat${maxSeats === 1 ? "" : "s"}`;

/** One row per AI feature, its default (listed first) marked:
 *  "Portal agent" → "Claude Sonnet 4.6 (default), Claude Haiku 4.5". */
export const formatRoleModels = (
  models: { role: AiModelRole; models: { displayName: string }[] }[]
): { label: string; value: string }[] =>
  models.map(({ role, models: offered }) => ({
    label: AI_MODEL_ROLE_INFO[role].name,
    value: offered
      .map((m, i) => (i === 0 ? `${m.displayName} (default)` : m.displayName))
      .join(", "),
  }));

/** Providers by their display names, each once, in first-seen order. */
export const formatProviderNames = (
  providers: AiConnectionType[]
): string[] => [...new Set(providers.map((p) => AI_PROVIDER_NAMES[p]))];
