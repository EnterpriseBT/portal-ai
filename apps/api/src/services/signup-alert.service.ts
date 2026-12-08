/**
 * The sign-up alert (#1230): tells the operator's `SIGNUP_ALERT_EMAIL` about
 * each self-serve sign-up that provisions a new organization.
 *
 * `ensureProvisioned` calls `notify` after the provisioning transaction
 * commits and doesn't await it, so the alert never delays, fails or rolls back
 * a sign-up. `notify` never throws. Its log lines carry the organization id
 * and an error code or name only, never the owner's name or email.
 */

import { resolveEmailConfig } from "../config/email.config.js";
import type { OrganizationSelect, UserSelect } from "../db/schema/zod.js";
import { renderSignupAlertEmail } from "../emails/signup-alert.email.js";
import { createLogger } from "../utils/logger.util.js";
import { DbService } from "./db.service.js";
import { MailerService } from "./mailer.service.js";

const logger = createLogger({ module: "signup-alert" });

export class SignupAlertService {
  /** Where the alert goes, or null when the install sends none. */
  static recipient(): string | null {
    if (!MailerService.isEnabled()) return null;
    return resolveEmailConfig().config.signupAlertTo;
  }

  static async notify(input: {
    user: Pick<UserSelect, "name" | "email">;
    organization: Pick<OrganizationSelect, "id" | "name" | "tier" | "created">;
  }): Promise<void> {
    const organizationId = input.organization.id;
    try {
      const to = SignupAlertService.recipient();
      if (!to) return;

      const tier = await DbService.repository.tiers.findBySlug(
        input.organization.tier
      );
      const outcome = await MailerService.send(
        renderSignupAlertEmail({
          to,
          ownerName: input.user.name,
          ownerEmail: input.user.email,
          organizationName: input.organization.name,
          organizationId,
          signedUpAt: input.organization.created,
          tierName: tier?.displayName ?? input.organization.tier,
        })
      );
      if (outcome.status === "sent") {
        logger.info({ organizationId }, "Sign-up alert sent");
      } else {
        logger.warn(
          { organizationId, errorCode: outcome.errorCode },
          "Sign-up alert failed"
        );
      }
    } catch (err) {
      // The error's message can carry the owner's details: log its name only.
      logger.warn(
        {
          organizationId,
          errorName: err instanceof Error ? err.name : typeof err,
        },
        "Sign-up alert failed"
      );
    }
  }
}
