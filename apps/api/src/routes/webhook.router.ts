import { Router, Response, NextFunction } from "express";
import express from "express";
import { createLogger } from "../utils/logger.util.js";
import { ApiError } from "../services/http.service.js";
import { StripeService } from "../services/stripe.service.js";
import { BillingService } from "../services/billing.service.js";
import {
  TierGrantService,
  StripeGrantSource,
  AwsMarketplaceGrantSource,
} from "../services/tier-grant.service.js";
import { MarketplaceService } from "../services/marketplace.service.js";
import MessageValidator from "sns-validator";
import { ApiCode } from "../constants/api-codes.constants.js";
import { isSaas } from "../config/deploy-mode.js";
import { environment } from "../environment.js";
import { SesEventService } from "../services/ses-event.service.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "webhook-router" });

export const webhookRouter = Router();

// The Auth0 post-login sync webhook (`POST /api/webhooks/auth0/sync`) was
// removed in #577: on-first-token provisioning (metadata.middleware +
// ApplicationService.ensureProvisioned) makes it redundant and drops the
// Auth0-Action dependency. The Stripe + AWS-marketplace webhooks below stay.

/** Subscription lifecycle events the tier writer handles (#176 D3); every
 *  other verified type is recorded as `ignored`. */
/** The event types this endpoint acts on. Exported (#385) so
 *  `stripe-webhook-events.test.ts` can pin it against the runbook that tells
 *  an operator which types to subscribe the live endpoint to — the two have
 *  no other connection. Do not un-export to "tidy up". */
export const STRIPE_SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

/**
 * @openapi
 * /api/webhooks/stripe:
 *   post:
 *     tags:
 *       - Webhooks
 *     summary: Stripe subscription billing webhook
 *     description: >
 *       Receives Stripe events (signature-verified over the exact raw bytes;
 *       JWT-exempt). `customer.subscription.{created,updated,deleted}` events
 *       converge the organization's tier to the subscription's current state,
 *       dedup'd per event id through the `commercial_events` table; other event
 *       types are recorded as `ignored`. Every non-error outcome — applied,
 *       noop, unmatched, duplicate, ignored — returns 200 so Stripe stops
 *       redelivering; processing failures return 500 so Stripe retries.
 *     parameters:
 *       - in: header
 *         name: stripe-signature
 *         required: true
 *         schema:
 *           type: string
 *         description: Stripe's HMAC signature header (t=…,v1=…)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: A Stripe event envelope (raw bytes, not re-parsed)
 *     responses:
 *       200:
 *         description: Event received (any non-error outcome)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 received:
 *                   type: boolean
 *                   example: true
 *       400:
 *         description: Missing or invalid Stripe signature
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       503:
 *         description: Stripe webhook secret not configured (Stripe retries)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Processing failure (Stripe retries)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
// The Stripe entitlement webhook is a saas-only surface (#579): in residency
// mode the marketplace is the entitlement channel, so this route is not
// registered at all — a POST to it 404s rather than being handled.
if (isSaas()) {
  webhookRouter.post(
    "/stripe",
    // Raw body — the signature is computed over the exact posted bytes; a
    // parse/re-serialize round-trip would break verification (case 25).
    express.raw({ type: "application/json" }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!StripeService.isConfigured()) {
          return next(
            new ApiError(
              503,
              ApiCode.WEBHOOK_MISSING_SECRET,
              "Stripe webhook is not configured"
            )
          );
        }

        const signature = req.headers["stripe-signature"];
        if (!signature || typeof signature !== "string") {
          return next(
            new ApiError(
              400,
              ApiCode.WEBHOOK_MISSING_SIGNATURE,
              "Missing stripe-signature header"
            )
          );
        }

        // Fail-closed verification (throws ApiError 400 on mismatch).
        const event = StripeService.constructEvent(
          req.body as Buffer,
          signature
        );

        const outcome = STRIPE_SUBSCRIPTION_EVENTS.has(event.type)
          ? await TierGrantService.apply(new StripeGrantSource(), event)
          : await BillingService.recordIgnoredEvent(event);

        logger.info(
          { eventId: event.id, type: event.type, outcome },
          "Processed Stripe webhook event"
        );
        return res.status(200).json({ received: true });
      } catch (error) {
        if (error instanceof ApiError) return next(error);
        logger.error({ error }, "Stripe webhook processing failed");
        return next(
          new ApiError(
            500,
            ApiCode.WEBHOOK_SYNC_FAILED,
            "Failed to process Stripe webhook event"
          )
        );
      }
    }
  );
}

// The AWS Marketplace SNS entitlement webhook (#568). Registered always but
// gated at request time on marketplace config (a POST 404s when the rail is
// off) — the residency install's entitlement channel. SNS signs messages with
// X.509 (not HMAC), so verification goes through sns-validator.
const snsValidator = new MessageValidator();

function validateSnsSignature(message: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    snsValidator.validate(message as never, (err) =>
      err ? reject(err) : resolve()
    );
  });
}

/**
 * @openapi
 * /api/webhooks/aws-marketplace:
 *   post:
 *     tags:
 *       - Webhooks
 *     summary: AWS Marketplace entitlement SNS notification
 *     description: >
 *       Receives AWS Marketplace entitlement-change notifications over SNS.
 *       Confirms the subscription (SubscriptionConfirmation) and, on a
 *       Notification, converges the entitlement to `organizations.tier` via the
 *       marketplace grant source. Authenticated by the SNS X.509 signature.
 *     requestBody:
 *       required: true
 *       content:
 *         text/plain:
 *           schema:
 *             type: string
 *     responses:
 *       200:
 *         description: Processed, or subscription confirmed
 *       400:
 *         description: SNS signature verification failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: The marketplace rail is not configured
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
webhookRouter.post(
  "/aws-marketplace",
  express.text({ type: "*/*" }),
  async (req: Request, res: Response, next: NextFunction) => {
    if (!MarketplaceService.isConfigured()) {
      return next(
        new ApiError(
          404,
          ApiCode.MARKETPLACE_NOT_CONFIGURED,
          "AWS Marketplace is not configured"
        )
      );
    }

    let message: Record<string, unknown>;
    try {
      message =
        typeof req.body === "string"
          ? (JSON.parse(req.body) as Record<string, unknown>)
          : (req.body as Record<string, unknown>);
    } catch {
      return next(
        new ApiError(
          400,
          ApiCode.MARKETPLACE_SIGNATURE_INVALID,
          "Malformed SNS message body"
        )
      );
    }

    try {
      await validateSnsSignature(message);
    } catch (error) {
      logger.warn(
        { error },
        "AWS Marketplace SNS signature verification failed"
      );
      return next(
        new ApiError(
          400,
          ApiCode.MARKETPLACE_SIGNATURE_INVALID,
          "SNS signature verification failed"
        )
      );
    }

    try {
      if (
        message.Type === "SubscriptionConfirmation" &&
        typeof message.SubscribeURL === "string"
      ) {
        // Confirm the SNS subscription by fetching the SubscribeURL.
        await fetch(message.SubscribeURL);
        return res.status(200).json({ received: true, confirmed: true });
      }

      if (message.Type === "Notification") {
        const outcome = await TierGrantService.apply(
          new AwsMarketplaceGrantSource(),
          {
            MessageId: String(message.MessageId),
            action:
              typeof message.Subject === "string" ? message.Subject : undefined,
          }
        );
        logger.info(
          { messageId: message.MessageId, outcome },
          "Processed AWS Marketplace SNS notification"
        );
        return res.status(200).json({ received: true, outcome });
      }

      return res.status(200).json({ received: true });
    } catch (error) {
      logger.error({ error }, "AWS Marketplace webhook processing failed");
      return next(
        new ApiError(
          500,
          ApiCode.WEBHOOK_SYNC_FAILED,
          "Failed to process AWS Marketplace notification"
        )
      );
    }
  }
);

// ── SES delivery events (#1184) ────────────────────────────────────────

/** The region in an SNS topic ARN (`arn:aws:sns:<region>:<account>:<name>`). */
function topicRegion(topicArn: string): string | null {
  const parts = topicArn.split(":");
  return parts.length >= 6 && parts[2] === "sns" ? parts[3] : null;
}

/** Whether a SubscribeURL points at the topic's own regional SNS endpoint,
 *  so a forged confirmation can't make the API fetch an arbitrary URL. */
export function isSnsSubscribeUrl(url: string, topicArn: string): boolean {
  const region = topicRegion(topicArn);
  if (!region) return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" && u.hostname === `sns.${region}.amazonaws.com`
    );
  } catch {
    return false;
  }
}

/**
 * @openapi
 * /api/webhooks/ses:
 *   post:
 *     tags:
 *       - Webhooks
 *     summary: SES bounce and complaint events over SNS
 *     description: >
 *       Receives the SES configuration set's bounce and complaint events from
 *       the install's SNS topic (`SES_EVENTS_TOPIC_ARN`, the only topic
 *       accepted). Confirms the subscription when its URL is that region's SNS
 *       endpoint. A permanent bounce or a complaint marks the matching
 *       invitation email; any other event is acknowledged with no change.
 *       Authenticated by the SNS X.509 signature.
 *     requestBody:
 *       required: true
 *       content:
 *         text/plain:
 *           schema:
 *             type: string
 *     responses:
 *       200:
 *         description: Processed, ignored, or subscription confirmed
 *       400:
 *         description: Malformed message, bad signature, or another topic
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: SES events are not configured on this install
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
webhookRouter.post(
  "/ses",
  express.text({ type: "*/*" }),
  async (req: Request, res: Response, next: NextFunction) => {
    const topicArn = environment.SES_EVENTS_TOPIC_ARN?.trim();
    if (!topicArn) {
      return next(
        new ApiError(
          404,
          ApiCode.WEBHOOK_SES_UNCONFIGURED,
          "SES events are not configured"
        )
      );
    }

    const refuse = (message: string) =>
      next(new ApiError(400, ApiCode.WEBHOOK_INVALID_SIGNATURE, message));

    let message: Record<string, unknown>;
    try {
      message =
        typeof req.body === "string"
          ? (JSON.parse(req.body) as Record<string, unknown>)
          : (req.body as Record<string, unknown>);
    } catch {
      return refuse("Malformed SNS message body");
    }
    if (!message || typeof message !== "object") {
      return refuse("Malformed SNS message body");
    }

    try {
      await validateSnsSignature(message);
    } catch (error) {
      logger.warn({ error }, "SES SNS signature verification failed");
      return refuse("SNS signature verification failed");
    }

    // A validly signed message from someone else's topic is still not ours.
    if (message.TopicArn !== topicArn) {
      logger.warn(
        { messageId: message.MessageId },
        "SES webhook message from an unexpected topic"
      );
      return refuse("SNS message is not from the configured topic");
    }

    try {
      if (message.Type === "SubscriptionConfirmation") {
        const url = message.SubscribeURL;
        if (typeof url !== "string" || !isSnsSubscribeUrl(url, topicArn)) {
          return refuse("SubscribeURL is not this topic's SNS endpoint");
        }
        const confirmation = await fetch(url);
        if (!confirmation.ok) {
          // Not confirmed: answer an error so SNS retries the confirmation.
          throw new Error(
            `SNS subscription confirmation answered ${confirmation.status}`
          );
        }
        logger.info("Confirmed the SES events SNS subscription");
        return res.status(200).json({ received: true, confirmed: true });
      }

      if (message.Type === "Notification") {
        const updated = await SesEventService.apply(message.Message);
        return res.status(200).json({ received: true, updated });
      }

      return res.status(200).json({ received: true });
    } catch (error) {
      logger.error({ error }, "SES webhook processing failed");
      return next(
        new ApiError(
          500,
          ApiCode.WEBHOOK_SYNC_FAILED,
          "Failed to process SES event"
        )
      );
    }
  }
);
