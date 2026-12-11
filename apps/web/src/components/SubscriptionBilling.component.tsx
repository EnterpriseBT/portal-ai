import React from "react";

import Alert from "@mui/material/Alert";
import {
  Box,
  Button,
  Stack,
  Typography,
  type ActionGate,
} from "@portalai/core/ui";
import Link from "@mui/material/Link";

import { SALES_MAILTO } from "../utils/contact.util";

import { sdk } from "../api/sdk";
import { DataResult } from "./DataResult.component";
import { FormAlert } from "./FormAlert.component";
import { TierCardUI } from "./TierCard.component";
import { toServerError, type ServerError } from "../utils/api.util";
import {
  collapseContactTiers,
  sortTiersForDisplay,
} from "../utils/tier-format.util";

import type {
  BillingTier,
  OrganizationUsageGetResponse,
} from "@portalai/core/contracts";

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Container-responsive card grid (#357): each card is at least ~16rem wide and
 * the grid fits as many as the *container* allows, wrapping when they'd get
 * skinnier. MUI's viewport breakpoints couldn't see the sidebar — at ~900px
 * viewport with the sidebar expanded the container is far narrower yet still
 * rendered 3 columns, squeezing the cards. `auto-fit` sizes to the real
 * container width instead, so the sidebar no longer starves the cards. Still
 * effectively capped at 4 (#241): the grid renders ≤4 cards (contact tiers
 * collapse to one), so auto-fit never exceeds a 4-across row. `min(100%, …)`
 * keeps a single card from overflowing a container narrower than 16rem.
 */
const CARD_GRID_COLUMNS = "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))";

/** Present a tier slug as a human label, e.g. "enterprise-acme" → "Enterprise Acme". */
const formatTierSlug = (slug: string): string =>
  slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

/** A read-only current-plan card for a tier that isn't in the billing list
 *  (a managed, unlisted bespoke tier): synthesize a `BillingTier` from the
 *  org's resolved `TierPolicy` (#257). A `TierPolicy` carries no price/blurb,
 *  and `cta: "none"` means the card renders no action (Manage owns changes). */
const synthesizeCurrentPlanTier = (
  policy: OrganizationUsageGetResponse["tier"],
  displayName: string
): BillingTier => ({
  slug: policy.tier,
  displayName,
  policy,
  description: null,
  cta: "none",
  price: null,
  // The usage payload carries no per-feature models; Settings → AI models
  // shows this org's (#1180).
  models: [],
});

/** #691: shown once, in place of the plan-change and portal buttons a caller
 *  without billing.manage doesn't get. */
export const BILLING_PERMISSION_NOTE =
  "You don't have permission to manage billing.";

// ── Pure UI ──────────────────────────────────────────────────────────

export type SubscriptionBillingState =
  | "unsubscribed"
  | "subscribed"
  | "managed";

export interface SubscriptionBillingUIProps {
  /** Which of the tab's states to render (derived by the container). */
  state: SubscriptionBillingState;
  /** The caller holds `billing.manage`; without it the plan and portal
   *  actions are hidden (#691), and the note says the permission is missing. */
  canManageBilling: boolean;
  /** Human label of the org's current plan. */
  currentTierName: string;
  /** The org's current plan slug — flags the matching card. */
  currentTierSlug: string;
  /** The self-serve plan list (rendered only when unsubscribed). */
  tiers: BillingTier[];
  /** The org's current plan as a card, shown read-only in the subscribed +
   *  managed states (#257). Null while unresolved → card omitted (degrade). */
  currentPlanTier: BillingTier | null;
  onSubscribe: (tierSlug: string) => void;
  /** #260: switch an existing subscription to `tierSlug` (subscribed state). */
  onSwitch: (tierSlug: string) => void;
  onManage: () => void;
  /** True while a checkout/portal session is being minted. */
  isPending: boolean;
  serverError: ServerError | null;
  /** #939: a checkout just returned but Stripe hasn't confirmed the payment
   *  yet — say so, and hold Subscribe so it can't start a second one. */
  paymentProcessing?: boolean;
}

/** #939: why Subscribe is held after a checkout whose payment is pending. */
export const PAYMENT_PROCESSING_REASON = "Your payment is being processed";

export const SubscriptionBillingUI: React.FC<SubscriptionBillingUIProps> = ({
  state,
  canManageBilling,
  currentTierName,
  currentTierSlug,
  tiers,
  currentPlanTier,
  onSubscribe,
  onSwitch,
  onManage,
  isPending,
  serverError,
  paymentProcessing = false,
}) => {
  // On a custom plan (a `contact` tier is the org's current plan), show ONLY
  // that card — a custom-plan customer doesn't self-serve to the other tiers.
  // Otherwise show the full list to encourage upgrades (#241), collapsing any
  // duplicate `contact` tiers to a single "Enterprise" card (#536 — they all
  // render as the same generic teaser, so more than one is a visual dupe).
  // Sorted for display (#260): free → priced-ascending → contact, so the grid
  // reads Standard → Plus → Pro → Enterprise regardless of DB creation order.
  const currentTier = tiers.find((t) => t.slug === currentTierSlug);
  const subscribeGate: ActionGate | undefined = paymentProcessing
    ? { kind: "disable", reason: PAYMENT_PROCESSING_REASON }
    : undefined;
  const displayTiers =
    currentTier?.cta === "contact"
      ? [currentTier]
      : sortTiersForDisplay(collapseContactTiers(tiers));

  return (
    <Stack spacing={2}>
      {!canManageBilling && (
        <Typography variant="body2" color="text.secondary">
          {BILLING_PERMISSION_NOTE}
        </Typography>
      )}
      <FormAlert serverError={serverError} />

      <Typography variant="body1">
        Current plan: <strong>{currentTierName}</strong>
      </Typography>

      {paymentProcessing && (
        <Alert severity="info">
          Your payment is being processed — this page updates when it completes.
          Reload to check again.
        </Alert>
      )}

      {state === "managed" && (
        <Alert severity="info">
          {/* #369: a managed-plan customer told to "contact us" with no
              address is a dead end. Sales owns plan changes. */}
          Your plan is managed — <Link href={SALES_MAILTO}>contact us</Link> to
          make changes.
        </Alert>
      )}

      {/* #257: the current plan's policy, read-only, below the managed banner
          (a managed org's tier is unlisted, so it isn't in the grid). In the
          subscribed state the current plan is flagged within the grid below. */}
      {state === "managed" && currentPlanTier && (
        <Box sx={{ maxWidth: 360 }}>
          <TierCardUI
            tier={currentPlanTier}
            isCurrentPlan
            canManageBilling={canManageBilling}
            isPending={isPending}
            onSubscribe={onSubscribe}
          />
        </Box>
      )}

      {/* The plan grid — unsubscribed (Subscribe) and subscribed (Switch).
          The #241 custom-only collapse still applies. */}
      {(state === "unsubscribed" || state === "subscribed") && (
        <Stack spacing={1}>
          <Box
            sx={{
              display: "grid",
              gap: 2,
              gridTemplateColumns: CARD_GRID_COLUMNS,
              alignItems: "stretch",
            }}
          >
            {displayTiers.map((tier) => (
              <TierCardUI
                key={tier.slug}
                tier={tier}
                isCurrentPlan={tier.slug === currentTierSlug}
                canManageBilling={canManageBilling}
                isPending={isPending}
                onSubscribe={onSubscribe}
                isSubscribed={state === "subscribed"}
                onSwitch={onSwitch}
                subscribeGate={subscribeGate}
              />
            ))}
          </Box>
          {/* #217: display-only — Stripe Tax computes the actual amount at
            confirm/checkout from the billing address. */}
          <Typography variant="caption" color="text.secondary">
            Prices exclude tax, which is calculated at checkout.
          </Typography>
        </Stack>
      )}

      {state === "subscribed" && (
        <Box>
          {canManageBilling && (
            <Button
              type="button"
              variant="contained"
              disabled={isPending}
              onClick={onManage}
            >
              {isPending ? "Opening…" : "Manage subscription"}
            </Button>
          )}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Payment methods, invoices, and cancellation are handled in the
            secure Stripe billing portal.
          </Typography>
        </Box>
      )}
    </Stack>
  );
};

// ── Container ────────────────────────────────────────────────────────

export interface SubscriptionBillingProps {
  /** #939: set by Settings when the checkout return's sync found the
   *  payment still processing. */
  paymentProcessing?: boolean;
}

export const SubscriptionBilling: React.FC<SubscriptionBillingProps> = ({
  paymentProcessing = false,
}) => {
  const organizationResult = sdk.organizations.current();
  const tiersResult = sdk.billing.tiers();
  // #257: source the current tier's policy. Deliberately NOT in the DataResult
  // below — a usage hiccup must not blank the whole tab; the current-plan card
  // just degrades to omitted.
  const usageResult = sdk.organizations.usage();

  const checkoutMutation = sdk.billing.checkout();
  const portalMutation = sdk.billing.portal();

  // Redirect to the Stripe-hosted page; the mutation's `error` state is
  // surfaced through FormAlert, so a rejected mutate is swallowed here.
  const handleSubscribe = (tierSlug: string) => {
    checkoutMutation
      .mutateAsync({ tier: tierSlug })
      .then(({ url }) => window.location.replace(url))
      .catch(() => undefined);
  };
  // #260: switch an existing subscription — the portal's subscription-update
  // flow, deep-linked to the target tier. Same redirect + swallow as above.
  const handleSwitch = (tierSlug: string) => {
    portalMutation
      .mutateAsync({ tier: tierSlug })
      .then(({ url }) => window.location.replace(url))
      .catch(() => undefined);
  };
  const handleManage = () => {
    portalMutation
      .mutateAsync({})
      .then(({ url }) => window.location.replace(url))
      .catch(() => undefined);
  };

  return (
    <DataResult results={{ organizationResult, tiersResult }}>
      {({ organizationResult, tiersResult }) => {
        const { organization, capabilities } = organizationResult;
        const { tiers } = tiersResult;

        // State derivation (spec D5/#241 D6): a live subscription wins;
        // otherwise a current tier absent from the org-scoped list is a
        // managed custom plan (the fallback banner). A listed custom tier the
        // org is on renders as its own current-plan card, not "managed".
        const subscribed = organization.stripeSubscriptionId != null;
        const managed =
          !subscribed && !tiers.some((t) => t.slug === organization.tier);
        const state: SubscriptionBillingState = subscribed
          ? "subscribed"
          : managed
            ? "managed"
            : "unsubscribed";

        const currentTierName =
          tiers.find((t) => t.slug === organization.tier)?.displayName ??
          formatTierSlug(organization.tier);

        // #257: the current plan as a card — the listed BillingTier when it's
        // selectable (subscribed), else synthesized from the resolved
        // TierPolicy on usage() (managed/unlisted). Null while usage is
        // unresolved → the card is omitted.
        const currentPolicy = usageResult.data?.tier;
        const currentPlanTier: BillingTier | null =
          tiers.find((t) => t.slug === organization.tier) ??
          (currentPolicy
            ? synthesizeCurrentPlanTier(currentPolicy, currentTierName)
            : null);

        return (
          <SubscriptionBillingUI
            state={state}
            canManageBilling={capabilities["billing.manage"]}
            currentTierName={currentTierName}
            currentTierSlug={organization.tier}
            tiers={tiers}
            currentPlanTier={currentPlanTier}
            onSubscribe={handleSubscribe}
            onSwitch={handleSwitch}
            onManage={handleManage}
            isPending={checkoutMutation.isPending || portalMutation.isPending}
            serverError={toServerError(
              checkoutMutation.error ?? portalMutation.error
            )}
            paymentProcessing={paymentProcessing}
          />
        );
      }}
    </DataResult>
  );
};
