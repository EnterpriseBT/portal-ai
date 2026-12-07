/**
 * MailerService (#1184): the send outcome, the timeout, the error
 * classification, and what it logs. A fake transport stands in for SES/SMTP.
 */

import { describe, it, expect, jest, afterEach } from "@jest/globals";
import { Writable } from "node:stream";

import {
  MailerService,
  classifyEmailError,
  EMAIL_SEND_TIMEOUT_MS,
} from "../../services/mailer.service.js";
import type {
  MailTransport,
  OutboundEmail,
} from "../../services/mailer.service.js";
import { logger } from "../../utils/logger.util.js";

const LINK = "https://app.example/invitations/accept?token=" + "d".repeat(64);

const msg: OutboundEmail = {
  kind: "invitation",
  to: "invitee@example.com",
  subject: "Alex invited you to Acme on Portals AI",
  text: `Accept: ${LINK}`,
  html: `<a href="${LINK}">Accept</a>`,
};

const fake = (
  send: MailTransport["send"],
  provider: "ses" | "smtp" = "ses"
): MailTransport & { send: jest.Mock } =>
  ({ provider, send: jest.fn(send) }) as unknown as MailTransport & {
    send: jest.Mock;
  };

afterEach(() => {
  MailerService.setTransportForTests(undefined);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("MailerService", () => {
  it("hands the message to the transport and reports sent with the message id", async () => {
    const t = fake(async () => ({ messageId: "0100-abc" }));
    MailerService.setTransportForTests(t);

    expect(MailerService.isEnabled()).toBe(true);
    await expect(MailerService.send(msg)).resolves.toEqual({
      status: "sent",
      provider: "ses",
      messageId: "0100-abc",
    });
    expect(t.send.mock.calls[0][0]).toEqual(msg);
  });

  it("is disabled with no transport, and sending then is a programming error", async () => {
    MailerService.setTransportForTests(null);
    expect(MailerService.isEnabled()).toBe(false);
    await expect(MailerService.send(msg)).rejects.toThrow("mailer disabled");
  });

  it("times out a hung transport and reports failed/timeout", async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    MailerService.setTransportForTests(
      fake((_m, s) => {
        signal = s;
        return new Promise(() => undefined);
      }, "smtp")
    );

    const pending = MailerService.send(msg);
    await jest.advanceTimersByTimeAsync(EMAIL_SEND_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({
      status: "failed",
      provider: "smtp",
      errorCode: "timeout",
    });
    expect(signal?.aborted).toBe(true);
  });

  it("never throws on a provider error, and reports a fixed code", async () => {
    MailerService.setTransportForTests(
      fake(async () => {
        const e = new Error(
          "Email address is not verified: invitee@example.com"
        );
        e.name = "MessageRejected";
        throw e;
      })
    );
    await expect(MailerService.send(msg)).resolves.toEqual({
      status: "failed",
      provider: "ses",
      errorCode: "rejected",
    });
  });

  it("logs the kind and outcome but never the link, body, recipient or provider text", async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    const pino = (await import("pino")).default;
    const capture = pino({}, sink);
    // The module logger resolves `logger.child` on every call.
    (
      jest.spyOn(logger, "child") as unknown as jest.Mock<() => unknown>
    ).mockImplementation(() => capture);

    MailerService.setTransportForTests(
      fake(async () => {
        const e = new Error(
          `550 rejected ${LINK} for invitee@example.com`
        ) as Error & {
          responseCode: number;
        };
        e.responseCode = 550;
        throw e;
      }, "smtp")
    );
    const out = await MailerService.send(msg);
    expect(out).toMatchObject({ status: "failed", errorCode: "rejected" });

    const sent = fake(async () => ({ messageId: "m-1" }));
    MailerService.setTransportForTests(sent);
    await MailerService.send(msg);

    const all = lines.join("");
    expect(all).toContain("Email send failed");
    expect(all).toContain("Email sent");
    expect(all).not.toContain("d".repeat(64));
    expect(all).not.toContain("invitee@example.com");
    expect(all).not.toContain("Accept");
  });
});

describe("classifyEmailError", () => {
  it.each([
    [{ name: "AbortError" }, "timeout"],
    [{ code: "EAUTH" }, "auth"],
    [{ name: "AccessDeniedException" }, "auth"],
    [{ name: "TooManyRequestsException" }, "throttled"],
    [{ name: "MessageRejected" }, "rejected"],
    [{ code: "ECONNREFUSED" }, "connection"],
    [{ responseCode: 554 }, "rejected"],
    [{ name: "Error" }, "unknown"],
    ["a string", "unknown"],
  ])("%j → %s", (err, code) => {
    expect(classifyEmailError(err)).toBe(code);
  });
});
