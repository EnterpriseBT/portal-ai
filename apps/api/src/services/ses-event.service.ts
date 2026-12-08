/**
 * SES delivery events (#1184): a configuration set publishes bounce and
 * complaint events to an SNS topic, which posts them to
 * `POST /api/webhooks/ses`. Only a permanent bounce or a complaint changes an
 * invitation email's status; anything else is acknowledged and ignored.
 *
 * Addresses are never logged: SES's own suppression list keeps a bounced or
 * complaining address from being mailed again, so all this needs is the
 * message id the send recorded.
 */

import { DbService } from "./db.service.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "ses-event" });

export interface SesStatusChange {
  messageId: string;
  status: "bounced" | "complained";
}

/**
 * The status change an SES event (the SNS Notification's `Message`) carries,
 * or null when it carries none: a transient or undetermined bounce, a
 * delivery, an open, or anything unparseable.
 */
export function parseSesEvent(message: unknown): SesStatusChange | null {
  let event: unknown = message;
  if (typeof message === "string") {
    try {
      event = JSON.parse(message);
    } catch {
      return null;
    }
  }
  if (!event || typeof event !== "object") return null;
  const e = event as {
    eventType?: unknown;
    notificationType?: unknown;
    mail?: { messageId?: unknown };
    bounce?: { bounceType?: unknown };
  };
  const messageId = e.mail?.messageId;
  if (typeof messageId !== "string" || messageId.length === 0) return null;
  // Event publishing sends `eventType`; identity notifications send
  // `notificationType`. Accept either.
  const type = e.eventType ?? e.notificationType;
  if (type === "Bounce" && e.bounce?.bounceType === "Permanent") {
    return { messageId, status: "bounced" };
  }
  if (type === "Complaint") return { messageId, status: "complained" };
  return null;
}

export class SesEventService {
  /**
   * Apply one SES event. Returns whether a recorded send changed: false for
   * an event that carries no change, or one naming a message this install
   * never sent (or that already left `sent`).
   */
  static async apply(message: unknown, now = Date.now()): Promise<boolean> {
    const change = parseSesEvent(message);
    if (!change) return false;
    const updated = await DbService.repository.invitationEmails.markByMessageId(
      change.messageId,
      change.status,
      now
    );
    logger.info(
      { messageId: change.messageId, status: change.status, updated },
      "Applied SES delivery event"
    );
    return updated;
  }
}
