import React, { useId, useState } from "react";

import Chip from "@mui/material/Chip";
import Collapse from "@mui/material/Collapse";
import Link from "@mui/material/Link";
import WorkspacePremium from "@mui/icons-material/WorkspacePremium";
import {
  Box,
  Card,
  CardContent,
  Divider,
  GatedButton,
  Stack,
  Typography,
  type ActionGate,
} from "@portalai/core/ui";
import {
  formatAgentTurns,
  formatRoleModels,
  formatSeats,
} from "@portalai/core/utils";

import { SUPPORT_MAILTO } from "../utils/contact.util";
import {
  formatAllocation,
  formatOverage,
  formatPeriod,
  formatPerToolCaps,
  formatPrice,
  entitlementPackNames,
  tierProviderNames,
} from "../utils/tier-format.util";

import type { BillingTier } from "@portalai/core/contracts";

/** A `contact` tier shown as an upgrade teaser (not the org's current plan)
 *  presents generically — the operator's specific plan name + blurb are shown
 *  only once the org is actually on it (#241). */
const GENERIC_CONTACT_TIER_LABEL = "Enterprise";

export interface TierCardUIProps {
  /** The tier to render. */
  tier: BillingTier;
  /** Whether this tier is the org's current plan (drives the grid + CTA copy). */
  isCurrentPlan: boolean;
  /** Owner-only actions render disabled + tooltip for non-owners. */
  canManageBilling: boolean;
  /** True while a checkout session is being minted. */
  isPending: boolean;
  /** Invoked with the tier slug for a `subscribe` tier (new subscription). */
  onSubscribe: (tierSlug: string) => void;
  /** #939: gates Subscribe (not Switch) — disabled while a payment from a
   *  just-finished checkout is still processing. Omitted = allow. */
  subscribeGate?: ActionGate;
  /** #260: whether the org already has a subscription — flips the CTA on a
   *  non-current priced tier from "Subscribe" to "Switch to this plan". */
  isSubscribed?: boolean;
  /** #260: invoked with the tier slug to switch an existing subscription. */
  onSwitch?: (tierSlug: string) => void;
}

/**
 * One plan card (#241). Renders every policy dimension for a public tier or the
 * current plan; a `contact` (custom) tier shown only as an *upgrade teaser*
 * hides the grid and shows title + blurb + a "Contact support" link. The CTA is
 * driven entirely by `tier.cta` (the contract's single source of truth).
 */
export const TierCardUI: React.FC<TierCardUIProps> = ({
  tier,
  isCurrentPlan,
  canManageBilling,
  isPending,
  onSubscribe,
  isSubscribed = false,
  onSwitch,
  subscribeGate,
}) => {
  const { policy, cta } = tier;
  // #1180: toolpacks and AI models fold away so the cards stay scannable.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  // An upgrade teaser for a custom tier presents generically: no specific
  // name, no negotiated policy, no client-specific blurb until the org is on it.
  const isContactTeaser = cta === "contact" && !isCurrentPlan;
  const showGrid = !isContactTeaser;
  const title = isContactTeaser ? GENERIC_CONTACT_TIER_LABEL : tier.displayName;

  const priceLine =
    cta === "subscribe"
      ? formatPrice(tier.price)
      : cta === "contact"
        ? "Custom pricing"
        : "Free";

  const rows = [
    { label: "Seats", value: formatSeats(policy.maxSeats) },
    { label: "Free tools", value: formatAllocation(policy.allocations.free) },
    {
      label: "Metered tools",
      value: formatAllocation(policy.allocations.metered),
    },
    {
      label: "Expensive tools",
      value: formatAllocation(policy.allocations.expensive),
    },
    // #498: the un-charged send ceiling — informational, never billed.
    { label: "Agent turns", value: formatAgentTurns(policy.agentTurns) },
    { label: "Billing period", value: formatPeriod(policy.period) },
    { label: "When a limit is hit", value: formatOverage(policy.overage) },
    {
      label: "Custom toolpacks",
      value: policy.entitlements.customToolpacks ? "Allowed" : "Not allowed",
    },
  ];
  const caps = formatPerToolCaps(policy.perToolCaps);
  const packNames = entitlementPackNames(policy.entitlements.builtinToolpacks);
  const modelRows = formatRoleModels(tier.models);
  const providers = tierProviderNames(tier.models);
  const detailsSubject = modelRows.length
    ? "toolpacks and AI models"
    : "toolpacks";

  return (
    <Card
      variant="outlined"
      sx={{ height: "100%", display: "flex", flexDirection: "column" }}
    >
      <CardContent
        sx={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          width: "100%",
        }}
      >
        <Stack
          spacing={1}
          alignItems={isContactTeaser ? "center" : "flex-start"}
        >
          {/* Decorative flourish for the Enterprise teaser — makes the
              highest-value plan read as premium rather than empty. */}
          {isContactTeaser && (
            <WorkspacePremium
              color="primary"
              aria-hidden
              data-testid="enterprise-teaser-icon"
              sx={{ fontSize: 48, mt: 1 }}
            />
          )}

          {/* Wrap so the "Current plan" chip drops below the title on a narrow
              card (small screen / expanded sidebar) instead of clipping past
              the right padding (#357). `useFlexGap` makes the spacing a `gap`,
              which survives the wrap (margin-based spacing would not). */}
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            flexWrap="wrap"
            alignItems="center"
          >
            <Typography variant="h3" sx={{ fontSize: "1.1rem" }}>
              {title}
            </Typography>
            {isCurrentPlan && (
              <Chip label="Current plan" size="small" color="primary" />
            )}
          </Stack>

          <Typography variant="body2" color="text.secondary">
            {priceLine}
          </Typography>

          {isContactTeaser && (
            <Typography variant="body2" color="text.secondary" align="center">
              Allocations, toolpack entitlements, and support tailored to your
              organization — not a fixed self-serve plan.
            </Typography>
          )}

          {tier.description && !isContactTeaser && (
            <Typography variant="body2">{tier.description}</Typography>
          )}

          {showGrid && (
            <>
              <Divider flexItem />
              {rows.map((r) => (
                <Typography
                  key={r.label}
                  variant="body2"
                  color="text.secondary"
                >
                  <strong>{r.label}:</strong> {r.value}
                </Typography>
              ))}
              {caps.length > 0 && (
                <Typography variant="body2" color="text.secondary">
                  <strong>Per-tool caps:</strong> {caps.join("; ")}
                </Typography>
              )}
              <Link
                component="button"
                type="button"
                variant="body2"
                aria-expanded={detailsOpen}
                aria-controls={detailsOpen ? detailsId : undefined}
                onClick={() => setDetailsOpen((o) => !o)}
              >
                {`${detailsOpen ? "Hide" : "Show"} ${detailsSubject}`}
              </Link>
              <Collapse in={detailsOpen} unmountOnExit>
                <Stack id={detailsId} spacing={1}>
                  <Typography variant="body2" color="text.secondary">
                    <strong>Toolpacks:</strong>{" "}
                    {packNames.length ? packNames.join(", ") : "None"}
                  </Typography>
                  {providers.length > 0 && (
                    <Typography variant="body2" color="text.secondary">
                      <strong>AI providers:</strong> {providers.join(", ")}
                    </Typography>
                  )}
                  {modelRows.map((r) => (
                    <Typography
                      key={r.label}
                      variant="body2"
                      color="text.secondary"
                    >
                      <strong>{r.label}:</strong> {r.value}
                    </Typography>
                  ))}
                </Stack>
              </Collapse>
            </>
          )}
        </Stack>

        {/* CTA pinned to the bottom so it aligns across cards of varying
            content height (the card is a full-height flex column). */}
        <Box sx={{ mt: "auto", pt: 2, width: "100%" }}>
          {/* #691: plan changes need billing.manage; without it there's no
              button (the billing page says why, once). */}
          {cta === "subscribe" && !isCurrentPlan && canManageBilling && (
            <GatedButton
              type="button"
              variant="contained"
              gate={isSubscribed ? undefined : subscribeGate}
              disabled={isPending}
              onClick={() =>
                isSubscribed ? onSwitch?.(tier.slug) : onSubscribe(tier.slug)
              }
            >
              {isPending
                ? "Redirecting…"
                : isSubscribed
                  ? "Switch to this plan"
                  : "Subscribe"}
            </GatedButton>
          )}

          {cta === "contact" && (
            <Stack
              spacing={0.5}
              alignItems={isContactTeaser ? "center" : "flex-start"}
            >
              <Link href={SUPPORT_MAILTO} variant="body2">
                {isCurrentPlan
                  ? "Contact support to manage/update your plan"
                  : "Contact support"}
              </Link>
              {isContactTeaser && (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  align="center"
                >
                  Reach out to our team to scope a plan for your volume and
                  needs.
                </Typography>
              )}
            </Stack>
          )}
        </Box>
      </CardContent>
    </Card>
  );
};
