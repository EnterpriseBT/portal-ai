import type {
  EmailDelivery,
  InvitationResponse,
} from "@portalai/core/contracts";
import type { InvitationEmailStatus } from "@portalai/core/models";

import type { SuccessSeverity } from "./api.util";

/**
 * What an invite or resend did with its email (#1184), in the user's words.
 * The invitation exists in every case; only the email differs. A send that
 * didn't happen warns (the user has to share the link themselves), so the
 * toast stays until it's read.
 */

type DeliveryStatus = EmailDelivery["status"];

const deliveryStatus = (inv: InvitationResponse): DeliveryStatus =>
  inv.emailDelivery?.status ?? "not_requested";

/** The toast message after an invite (`resent: false`) or a resend. */
export const invitationOutcomeMessage = (
  inv: InvitationResponse,
  resent = false
): string => {
  switch (deliveryStatus(inv)) {
    case "sent":
      return `Invitation emailed to ${inv.email}.`;
    case "failed":
      return `We couldn't email ${inv.email}. Copy the link below and send it yourself.`;
    case "rate_limited":
      return "Your organization has reached today's invitation email limit. Copy the link below and send it yourself.";
    case "not_requested":
      return resent ? "New invite link generated" : "Invitation created";
  }
};

/** A send that was asked for and didn't happen warns; anything else succeeds. */
export const invitationOutcomeSeverity = (
  inv: InvitationResponse
): SuccessSeverity => {
  const status = deliveryStatus(inv);
  return status === "failed" || status === "rate_limited"
    ? "warning"
    : "success";
};

/** Whether the invite went out by email, so the link can stay tucked away. */
export const wasEmailed = (inv: InvitationResponse): boolean =>
  deliveryStatus(inv) === "sent";

/** The Delivery column's text for an invitation's latest send. */
export const EMAIL_STATUS_LABEL: Record<InvitationEmailStatus, string> = {
  sent: "Emailed",
  failed: "Not delivered",
  bounced: "Bounced",
  complained: "Marked as spam",
};
