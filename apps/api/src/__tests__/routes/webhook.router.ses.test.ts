/**
 * POST /api/webhooks/ses (#1184): SES bounce and complaint events over SNS.
 * The SNS signature check and the send record are mocked, so the route's
 * gates are asserted directly: unconfigured, bad signature, another topic, a
 * forged SubscribeURL, and which events change a send.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import express from "express";
import request from "supertest";
import type { Request, Response, NextFunction } from "express";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError, HttpService } from "../../services/http.service.js";

const TOPIC = "arn:aws:sns:us-east-1:123456789012:portalai-dev-ses-events";

let mockValidateOk = true;
jest.unstable_mockModule("sns-validator", () => ({
  default: class {
    validate(message: unknown, cb: (err: Error | null, m?: unknown) => void) {
      if (mockValidateOk) cb(null, message);
      else cb(new Error("signature mismatch"));
    }
  },
}));

const markByMessageId =
  jest.fn<(id: string, status: string, at: number) => Promise<boolean>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { invitationEmails: { markByMessageId } } },
}));

const { environment } = await import("../../environment.js");
const { webhookRouter, isSnsSubscribeUrl } =
  await import("../../routes/webhook.router.js");

const buildApp = () => {
  const app = express();
  app.use("/api/webhooks", webhookRouter);
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) return HttpService.error(res, err);
    return res.status(500).json({ success: false });
  });
  return app;
};

const fetchSpy = jest
  .fn<typeof fetch>()
  .mockResolvedValue({ ok: true } as never);
global.fetch = fetchSpy as typeof fetch;

const post = (message: Record<string, unknown>) =>
  request(buildApp())
    .post("/api/webhooks/ses")
    .set("Content-Type", "text/plain")
    .send(JSON.stringify(message));

const notification = (event: Record<string, unknown>) => ({
  Type: "Notification",
  MessageId: "sns-1",
  TopicArn: TOPIC,
  Message: JSON.stringify(event),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockValidateOk = true;
  environment.SES_EVENTS_TOPIC_ARN = TOPIC;
  markByMessageId.mockResolvedValue(true);
});

describe("POST /api/webhooks/ses (#1184)", () => {
  it("404s when no SES events topic is configured", async () => {
    environment.SES_EVENTS_TOPIC_ARN = undefined;
    const res = await post(notification({ eventType: "Complaint" }));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.WEBHOOK_SES_UNCONFIGURED);
  });

  it("refuses a message whose SNS signature doesn't verify", async () => {
    mockValidateOk = false;
    const res = await post(
      notification({
        eventType: "Complaint",
        mail: { messageId: "ses-1" },
      })
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.WEBHOOK_INVALID_SIGNATURE);
    expect(markByMessageId).not.toHaveBeenCalled();
  });

  it("refuses a signed message from another topic", async () => {
    const res = await post({
      ...notification({
        eventType: "Complaint",
        mail: { messageId: "ses-1" },
      }),
      TopicArn: "arn:aws:sns:us-east-1:999999999999:someone-else",
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.WEBHOOK_INVALID_SIGNATURE);
    expect(markByMessageId).not.toHaveBeenCalled();
  });

  it("confirms the subscription only through the topic's own SNS endpoint", async () => {
    const forged = await post({
      Type: "SubscriptionConfirmation",
      TopicArn: TOPIC,
      SubscribeURL: "https://attacker.example/confirm",
    });
    expect(forged.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();

    const url =
      "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t";
    const real = await post({
      Type: "SubscriptionConfirmation",
      TopicArn: TOPIC,
      SubscribeURL: url,
    });
    expect(real.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledWith(url);
  });

  it("doesn't report a refused confirmation as confirmed, so SNS retries", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 403 } as never);
    const res = await post({
      Type: "SubscriptionConfirmation",
      TopicArn: TOPIC,
      SubscribeURL:
        "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t",
    });
    expect(res.status).toBe(500);
    expect(res.body.confirmed).toBeUndefined();
  });

  it("marks the send bounced on a permanent bounce", async () => {
    const res = await post(
      notification({
        eventType: "Bounce",
        bounce: { bounceType: "Permanent" },
        mail: { messageId: "ses-1" },
      })
    );
    expect(res.status).toBe(200);
    expect(markByMessageId).toHaveBeenCalledWith(
      "ses-1",
      "bounced",
      expect.any(Number)
    );
  });

  it("ignores a transient bounce and other events", async () => {
    for (const event of [
      {
        eventType: "Bounce",
        bounce: { bounceType: "Transient" },
        mail: { messageId: "ses-1" },
      },
      { eventType: "Delivery", mail: { messageId: "ses-1" } },
    ]) {
      const res = await post(notification(event));
      expect(res.status).toBe(200);
      expect(res.body.updated).toBe(false);
    }
    expect(markByMessageId).not.toHaveBeenCalled();
  });

  it("marks the send complained on a complaint", async () => {
    const res = await post(
      notification({ eventType: "Complaint", mail: { messageId: "ses-2" } })
    );
    expect(res.status).toBe(200);
    expect(markByMessageId).toHaveBeenCalledWith(
      "ses-2",
      "complained",
      expect.any(Number)
    );
  });
});

describe("isSnsSubscribeUrl (#1184)", () => {
  it("accepts only https on the topic region's SNS host", () => {
    expect(
      isSnsSubscribeUrl("https://sns.us-east-1.amazonaws.com/?x=1", TOPIC)
    ).toBe(true);
    expect(
      isSnsSubscribeUrl("http://sns.us-east-1.amazonaws.com/?x=1", TOPIC)
    ).toBe(false);
    expect(
      isSnsSubscribeUrl("https://sns.eu-west-1.amazonaws.com/?x=1", TOPIC)
    ).toBe(false);
    expect(
      isSnsSubscribeUrl(
        "https://sns.us-east-1.amazonaws.com.evil.example/",
        TOPIC
      )
    ).toBe(false);
    expect(isSnsSubscribeUrl("not a url", TOPIC)).toBe(false);
  });
});
