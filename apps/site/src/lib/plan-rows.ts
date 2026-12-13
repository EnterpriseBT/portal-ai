/**
 * Pricing-card plan rows (#1183).
 *
 * Every plan fact a card states comes from the build snapshot, worded by
 * `@portalai/core/utils`, the helpers Settings → Billing uses, so the site
 * and the app say the same thing about a plan. Nothing here is a literal
 * plan fact.
 */

import type { PublicSiteTier } from "@portalai/core/contracts";
import {
  formatAgentTurns,
  formatProviderNames,
  formatRoleModels,
  formatSeats,
} from "@portalai/core/utils";

export interface PlanRow {
  label: string;
  value: string;
}

export interface PlanRows {
  /** Seats and agent turns, under the credit rows. */
  allowance: PlanRow[];
  /** The portal agent's models; null when the plan lists none. */
  agentModels: PlanRow | null;
  /** Which providers the plan lets an org use its own account with. */
  ownAccount: PlanRow;
  /** One row per AI feature, for the "Show models" disclosure. */
  allModels: PlanRow[];
}

export function planRows(
  tier: Pick<
    PublicSiteTier,
    "seats" | "agentTurns" | "models" | "ownProviderAccounts"
  >
): PlanRows {
  const allModels = formatRoleModels(tier.models);
  const agentIndex = tier.models.findIndex((m) => m.role === "agent");
  const providers = formatProviderNames(tier.ownProviderAccounts);
  return {
    allowance: [
      { label: "Seats", value: formatSeats(tier.seats) },
      { label: "Agent turns", value: formatAgentTurns(tier.agentTurns) },
    ],
    agentModels:
      agentIndex === -1
        ? null
        : { label: "Portal agent models", value: allModels[agentIndex].value },
    ownAccount: {
      label: "Your own AI provider account",
      value: providers.length > 0 ? providers.join(", ") : "Not included",
    },
    allModels,
  };
}
