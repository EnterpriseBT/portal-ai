/**
 * SMTP transport (#1184): the operator's own relay, through nodemailer. TLS is
 * always on: `tls` is implicit TLS (usually 465), `starttls` upgrades a plain
 * connection and refuses to continue without it (usually 587). A relay's
 * acceptance is all this transport sees: bounces go back to the relay's
 * mailbox, so an SMTP install reports `sent` or `failed` only.
 */

import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";

import type { EmailSender, SmtpSettings } from "../../config/email.config.js";
import type { MailTransport, OutboundEmail } from "./mail-transport.js";

/**
 * Per-step timeouts. Connect + greeting + one socket wait must stay inside
 * `MailerService`'s 10 s send timeout, and its abort closes the connection.
 */
const SMTP_CONNECT_TIMEOUT_MS = 3000;
const SMTP_GREETING_TIMEOUT_MS = 2000;
const SMTP_SOCKET_TIMEOUT_MS = 4000;

export function createSmtpTransporter(smtp: SmtpSettings): Transporter {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.security === "tls",
    requireTLS: smtp.security === "starttls",
    auth: smtp.auth
      ? { user: smtp.auth.user, pass: smtp.auth.password }
      : undefined,
    tls: { rejectUnauthorized: smtp.tlsRejectUnauthorized },
    connectionTimeout: SMTP_CONNECT_TIMEOUT_MS,
    greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
    // Never let nodemailer log: its debug output would carry the message.
    logger: false,
    debug: false,
  });
}

export class SmtpTransport implements MailTransport {
  readonly provider = "smtp" as const;
  private readonly transporter: Transporter;

  constructor(
    private readonly from: EmailSender,
    smtp: SmtpSettings,
    transporter?: Transporter
  ) {
    this.transporter = transporter ?? createSmtpTransporter(smtp);
  }

  async send(
    msg: OutboundEmail,
    signal: AbortSignal
  ): Promise<{ messageId: string | null }> {
    if (signal.aborted) throw signal.reason;
    // nodemailer closes this send's connection on abort, so a send reported
    // as timed out never reaches the relay's end of DATA afterwards.
    const info = await this.transporter.sendMail({
      from: { name: this.from.name, address: this.from.address },
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      headers: { "X-Portals-Email-Kind": msg.kind },
      signal,
    });
    return { messageId: info.messageId ?? null };
  }

  async verify(): Promise<void> {
    await this.transporter.verify();
  }
}
