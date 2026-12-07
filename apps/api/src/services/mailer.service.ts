/**
 * The email capability (#1184): one `send` over whichever provider the install
 * configured (`EMAIL_PROVIDER`: `ses`, `smtp` or `off`).
 *
 * `send` never throws. It bounds the call with a timeout, reduces any failure
 * to a fixed `EmailErrorCode`, and logs only the kind, provider and outcome:
 * never the recipient's link, the body, or the provider's own error text,
 * which can echo the message back. Callers check `isEnabled()` first; sending
 * while email is off is a programming error.
 */

import { resolveEmailConfig } from "../config/email.config.js";
import type { EmailConfig } from "../config/email.config.js";
import { createLogger } from "../utils/logger.util.js";
import type {
  MailTransport,
  OutboundEmail,
} from "./transports/mail-transport.js";
import { SesTransport } from "./transports/ses.transport.js";
import { SmtpTransport } from "./transports/smtp.transport.js";

export type {
  EmailKind,
  MailTransport,
  OutboundEmail,
} from "./transports/mail-transport.js";

const logger = createLogger({ module: "mailer" });

export const EMAIL_ERROR_CODES = [
  "timeout",
  "rejected",
  "auth",
  "connection",
  "throttled",
  "unknown",
] as const;
export type EmailErrorCode = (typeof EMAIL_ERROR_CODES)[number];

export type SendOutcome =
  | { status: "sent"; provider: "ses" | "smtp"; messageId: string | null }
  | { status: "failed"; provider: "ses" | "smtp"; errorCode: EmailErrorCode };

/** The whole send, connection included. */
export const EMAIL_SEND_TIMEOUT_MS = 10_000;

const SMTP_CONNECTION_CODES = new Set([
  "ECONNECTION",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ESOCKET",
  "EDNS",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ETLS",
]);
const SES_REJECTED = new Set([
  "MessageRejected",
  "MailFromDomainNotVerifiedException",
  "AccountSuspendedException",
  "SendingPausedException",
  "BadRequestException",
  "NotFoundException",
]);
const SES_THROTTLED = new Set([
  "TooManyRequestsException",
  "LimitExceededException",
  "ThrottlingException",
]);
const SES_AUTH = new Set([
  "AccessDeniedException",
  "UnrecognizedClientException",
  "InvalidClientTokenId",
  "ExpiredTokenException",
  "CredentialsProviderError",
]);

/**
 * Reduce a transport failure to a fixed code. Reads only the error's name and
 * code fields, never its message.
 */
export function classifyEmailError(err: unknown): EmailErrorCode {
  if (!err || typeof err !== "object") return "unknown";
  const e = err as { name?: unknown; code?: unknown; responseCode?: unknown };
  const name = typeof e.name === "string" ? e.name : "";
  const code = typeof e.code === "string" ? e.code : "";
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  if (code === "EAUTH" || SES_AUTH.has(name)) return "auth";
  if (SES_THROTTLED.has(name)) return "throttled";
  if (SES_REJECTED.has(name)) return "rejected";
  if (code === "EENVELOPE" || code === "EMESSAGE") return "rejected";
  if (SMTP_CONNECTION_CODES.has(code)) return "connection";
  if (typeof e.responseCode === "number" && e.responseCode >= 500) {
    return "rejected";
  }
  return "unknown";
}

function timeoutError(): Error {
  const e = new Error("email send timed out");
  e.name = "TimeoutError";
  return e;
}

export function buildTransport(config: EmailConfig): MailTransport | null {
  switch (config.provider) {
    case "off":
      return null;
    case "ses":
      return new SesTransport(config.from, config.ses);
    case "smtp":
      return new SmtpTransport(config.from, config.smtp);
  }
}

export class MailerService {
  // undefined = not built yet; null = email off.
  private static transport: MailTransport | null | undefined;

  private static getTransport(): MailTransport | null {
    if (MailerService.transport === undefined) {
      // The boot guard has already refused an invalid config, so a throw here
      // means a process that skipped it (a script): treat it as email off.
      try {
        MailerService.transport = buildTransport(resolveEmailConfig().config);
      } catch {
        MailerService.transport = null;
      }
    }
    return MailerService.transport;
  }

  /** Whether this install can send email. */
  static isEnabled(): boolean {
    return MailerService.getTransport() !== null;
  }

  /** The provider sends go through, or null when email is off. */
  static provider(): "ses" | "smtp" | null {
    return MailerService.getTransport()?.provider ?? null;
  }

  /** Send one message. Never throws; `failed` carries a fixed code. */
  static async send(msg: OutboundEmail): Promise<SendOutcome> {
    const transport = MailerService.getTransport();
    if (!transport) throw new Error("mailer disabled");

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = timeoutError();
        controller.abort(err);
        reject(err);
      }, EMAIL_SEND_TIMEOUT_MS);
    });
    try {
      const { messageId } = await Promise.race([
        transport.send(msg, controller.signal),
        timeout,
      ]);
      logger.info(
        { kind: msg.kind, provider: transport.provider, messageId },
        "Email sent"
      );
      return { status: "sent", provider: transport.provider, messageId };
    } catch (err) {
      const errorCode = classifyEmailError(err);
      logger.warn(
        { kind: msg.kind, provider: transport.provider, errorCode },
        "Email send failed"
      );
      return { status: "failed", provider: transport.provider, errorCode };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tests only: `null` turns email off, a transport turns it on, `undefined`
   * goes back to the install's config.
   */
  static setTransportForTests(t: MailTransport | null | undefined): void {
    MailerService.transport = t;
  }
}
