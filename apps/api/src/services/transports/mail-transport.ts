/**
 * The transport seam behind `MailerService` (#1184). A transport delivers one
 * message to its provider and returns the provider's message id; it never
 * logs. `MailerService` owns the timeout, the error classification and the
 * log line.
 */

export type EmailKind = "invitation" | "organization_ready" | "signup_alert";

export interface OutboundEmail {
  kind: EmailKind;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  readonly provider: "ses" | "smtp";
  send(
    msg: OutboundEmail,
    signal: AbortSignal
  ): Promise<{ messageId: string | null }>;
  /** Connect and authenticate once (SMTP's boot check). */
  verify?(): Promise<void>;
}
