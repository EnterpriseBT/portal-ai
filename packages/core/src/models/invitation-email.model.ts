import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * One invitation email send (#1184). Every attempt is a row: the latest per
 * invitation is the delivery status Members shows, the org's rows in the last
 * 24 h are its rate count, and the provider's message id ties a bounce back to
 * the send.
 *
 * `sent` means the provider accepted it, not that it arrived. SES may later
 * report `bounced` (permanent only) or `complained`; an SMTP relay reports
 * nothing after acceptance, so its rows stay `sent` or `failed`. `errorCode`
 * is a fixed class, never the provider's text, which can echo the message.
 *
 * Sync with the Drizzle `invitation_emails` table is enforced at compile time
 * via `apps/api/src/db/schema/type-checks.ts`.
 */
export const INVITATION_EMAIL_STATUSES = [
  "sent",
  "failed",
  "bounced",
  "complained",
] as const;
export const InvitationEmailStatusSchema = z.enum(INVITATION_EMAIL_STATUSES);
export type InvitationEmailStatus = z.infer<typeof InvitationEmailStatusSchema>;

export const EMAIL_DELIVERY_PROVIDERS = ["ses", "smtp"] as const;
export const EmailDeliveryProviderSchema = z.enum(EMAIL_DELIVERY_PROVIDERS);
export type EmailDeliveryProvider = z.infer<typeof EmailDeliveryProviderSchema>;

export const EMAIL_ERROR_CODES = [
  "timeout",
  "rejected",
  "auth",
  "connection",
  "throttled",
  "unknown",
] as const;
export const EmailErrorCodeSchema = z.enum(EMAIL_ERROR_CODES);
export type EmailErrorCode = z.infer<typeof EmailErrorCodeSchema>;

export const InvitationEmailSchema = CoreSchema.extend({
  organizationId: z.string(),
  invitationId: z.string(),
  provider: EmailDeliveryProviderSchema,
  status: InvitationEmailStatusSchema,
  /** The provider's id for the message; SES bounces arrive keyed by it. */
  providerMessageId: z.string().nullable(),
  errorCode: EmailErrorCodeSchema.nullable(),
  /** Epoch ms of the last status change. */
  statusAt: z.number(),
});

export type InvitationEmail = z.infer<typeof InvitationEmailSchema>;

export class InvitationEmailModel extends CoreModel<InvitationEmail> {
  get schema() {
    return InvitationEmailSchema;
  }

  parse(): InvitationEmail {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<InvitationEmail> {
    return this.schema.safeParse(this._model);
  }
}

export class InvitationEmailModelFactory extends ModelFactory<
  InvitationEmail,
  InvitationEmailModel
> {
  create(createdBy: string): InvitationEmailModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new InvitationEmailModel(baseModel.toJSON());
  }
}
