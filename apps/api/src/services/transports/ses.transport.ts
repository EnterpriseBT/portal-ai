/**
 * Amazon SES transport (#1184): the SES v2 `SendEmail` API over HTTPS, so the
 * SaaS egress stays on 443. Credentials come from the SDK's default chain (the
 * ECS task role, or the operator's session for a CLI spawn), never from env.
 * The configuration set, when set, routes Bounce and Complaint events to SNS.
 */

import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

import type { EmailSender, SesSettings } from "../../config/email.config.js";
import type { MailTransport, OutboundEmail } from "./mail-transport.js";

export class SesTransport implements MailTransport {
  readonly provider = "ses" as const;
  private readonly client: SESv2Client;

  constructor(
    private readonly from: EmailSender,
    private readonly settings: SesSettings,
    client?: SESv2Client
  ) {
    this.client =
      client ??
      new SESv2Client(settings.region ? { region: settings.region } : {});
  }

  async send(
    msg: OutboundEmail,
    signal: AbortSignal
  ): Promise<{ messageId: string | null }> {
    const out = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: `"${this.from.name}" <${this.from.address}>`,
        Destination: { ToAddresses: [msg.to] },
        Content: {
          Simple: {
            Subject: { Data: msg.subject, Charset: "UTF-8" },
            Body: {
              Text: { Data: msg.text, Charset: "UTF-8" },
              Html: { Data: msg.html, Charset: "UTF-8" },
            },
          },
        },
        ConfigurationSetName: this.settings.configurationSet,
        EmailTags: [{ Name: "kind", Value: msg.kind }],
      }),
      { abortSignal: signal }
    );
    return { messageId: out.MessageId ?? null };
  }
}
