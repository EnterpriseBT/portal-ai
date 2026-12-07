import { describe, it, expect, jest } from "@jest/globals";
import type { Transporter } from "nodemailer";

import {
  SmtpTransport,
  createSmtpTransporter,
} from "../../services/transports/smtp.transport.js";
import type { SmtpSettings } from "../../config/email.config.js";

/**
 * #1184 code review: MailerService abandons a send after 10 s. The SMTP
 * transport must hand that abort to nodemailer (which closes the send's
 * connection) and keep nodemailer's own per-step timeouts inside the budget,
 * or a send reported "not delivered" could still arrive with a link the
 * user has since replaced.
 */

const SMTP: SmtpSettings = {
  host: "relay.example",
  port: 587,
  security: "starttls",
  auth: null,
  tlsRejectUnauthorized: true,
} as unknown as SmtpSettings;

const MSG = {
  kind: "invitation" as const,
  to: "sam@example.com",
  subject: "s",
  text: "t",
  html: "<p>h</p>",
};

describe("SmtpTransport (#1184)", () => {
  it("hands the send's abort signal to nodemailer", async () => {
    const sendMail = jest.fn(async (_opts: Record<string, unknown>) => ({
      messageId: "<m@relay>",
    }));
    const transport = new SmtpTransport(
      { address: "invitations@example.com", name: "Portals AI" },
      SMTP,
      { sendMail } as unknown as Transporter
    );
    const controller = new AbortController();

    const out = await transport.send(MSG, controller.signal);

    expect(out).toEqual({ messageId: "<m@relay>" });
    expect(sendMail.mock.calls[0][0].signal).toBe(controller.signal);
  });

  it("doesn't start a send that was already abandoned", async () => {
    const sendMail = jest.fn();
    const transport = new SmtpTransport(
      { address: "invitations@example.com", name: "Portals AI" },
      SMTP,
      { sendMail } as unknown as Transporter
    );
    const controller = new AbortController();
    controller.abort(new Error("timeout"));

    await expect(transport.send(MSG, controller.signal)).rejects.toThrow(
      "timeout"
    );
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("keeps connect + greeting + one socket wait under the 10 s send timeout", () => {
    const options = (
      createSmtpTransporter(SMTP) as unknown as {
        options: {
          connectionTimeout: number;
          greetingTimeout: number;
          socketTimeout: number;
        };
      }
    ).options;
    expect(
      options.connectionTimeout +
        options.greetingTimeout +
        options.socketTimeout
    ).toBeLessThan(10_000);
  });
});
