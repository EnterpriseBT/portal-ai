/**
 * Organization settings writes (#907) for `PATCH /api/organization/:id`.
 *
 * `apply` writes a rename, a time zone (#1407), or both under a row lock,
 * and returns the values it replaced so the route's `org.update` audit
 * entries record what this write actually changed (two concurrent renames each see the other's
 * result, never the same stale name). Authorization is the route's job; this
 * service assumes it has already run.
 *
 * `syncStripeCustomerName` runs after commit and is best effort: the rename is
 * the record of truth, and a stale Stripe name is cosmetic and logged for
 * manual reconciliation. It sends the org's name as stored when it runs, which
 * narrows, but doesn't close, the window in which two syncs reaching Stripe
 * out of order leave it with the older name.
 */

import type { Organization } from "@portalai/core/models";

import { DbService } from "./db.service.js";
import { StripeService } from "./stripe.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "organization-update" });

/** The fields a write sets; an absent field is left as it is. */
export interface OrganizationUpdatePatch {
  name?: string;
  timezone?: string;
}

export interface OrganizationUpdateResult {
  organization: Organization;
  /** The row's values before this write. */
  previous: { name: string; timezone: string };
}

export class OrganizationUpdateService {
  /**
   * One transaction: lock the row, read it, write the fields the patch names
   * plus `updated`/`updatedBy`, and return the row with the values it
   * replaced. A missing or deleted org is `404 ORGANIZATION_NOT_FOUND`.
   */
  static async apply(
    orgId: string,
    patch: OrganizationUpdatePatch,
    userId: string
  ): Promise<OrganizationUpdateResult> {
    return DbService.transaction(async (tx) => {
      const current =
        await DbService.repository.organizations.findByIdForUpdate(orgId, tx);
      if (!current) {
        throw new ApiError(
          404,
          ApiCode.ORGANIZATION_NOT_FOUND,
          "Organization not found"
        );
      }

      const organization = (await DbService.repository.organizations.update(
        orgId,
        {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
          updated: Date.now(),
          updatedBy: userId,
        },
        tx
      ))!;
      return {
        organization: organization as Organization,
        previous: { name: current.name, timezone: current.timezone },
      };
    });
  }

  /**
   * Post-commit, best effort. A no-op without a Stripe customer or when Stripe
   * isn't configured; a failure is logged and never thrown. A rename that
   * lands while the first checkout is creating the customer is synced by that
   * checkout itself (`BillingService.createCheckout`, #938).
   */
  static async syncStripeCustomerName(organizationId: string): Promise<void> {
    if (!StripeService.isConfigured()) return;
    let stripeCustomerId: string | null = null;
    try {
      const current =
        await DbService.repository.organizations.findById(organizationId);
      stripeCustomerId = current?.stripeCustomerId ?? null;
      if (!current || !stripeCustomerId) return;
      await StripeService.updateCustomerName(stripeCustomerId, current.name);
    } catch (error) {
      logger.warn(
        {
          organizationId,
          stripeCustomerId,
          error,
        },
        "Failed to update the Stripe customer name after an organization rename — reconcile manually"
      );
    }
  }
}
