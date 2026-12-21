import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * Security audit log entry (#575) — one append-only row per security-relevant
 * action: logins, org/member changes, connector-credential create/update/use,
 * toolpack secret rotation, data export/delete. The tamper-evident trail a
 * SOC 2 reviewer (and an org owner) reads to answer "who did what, to what,
 * from where, and did it succeed".
 *
 * Distinct from the tool-usage ledger (#179), which is billing itemization.
 * Append-only with no update/delete path — enforced at the repository (no
 * mutating methods) and at the DB (a `REVOKE UPDATE, DELETE` in the
 * migration). Emission is fail-open: a failed write never blocks the audited
 * action (see `AuditService`).
 *
 * Sync with the Drizzle `audit_log` table is enforced at compile time via
 * `apps/api/src/db/schema/type-checks.ts`.
 */

/** The closed set of audited actions. A typed union so the read filter and
 *  every emission site key off the same contract (discovery D3). */
export const AUDIT_ACTIONS = [
  "auth.login",
  "org.create",
  "org.delete",
  /** #907: an org field changed; metadata `{ field, from, to }`. #935: a
   *  `defaultStationId` change added `fromName`/`toName`, the stations' names
   *  as of the change; #1114 removed the default station, so those are
   *  legacy entries only, still rendered in Activity. */
  "org.update",
  "member.add",
  "member.remove",
  "member.switch",
  "member.role.change",
  "member.role.add",
  "member.role.remove",
  "grant.create",
  "grant.revoke",
  "policy.create",
  "policy.update",
  "policy.delete",
  "role.create",
  "role.update",
  "role.delete",
  "policy.attach",
  "policy.detach",
  "group.create",
  "group.update",
  "group.delete",
  "group.member.add",
  "group.member.remove",
  "member.invite",
  "member.invite.accept",
  "member.invite.revoke",
  "member.invite.resend",
  "connector.credential.create",
  "connector.credential.update",
  "connector.credential.access",
  "toolpack.secret.rotate",
  /** #1179: an AI role's model changed; metadata `{ role, from, to }`, each
   *  side `{ modelId, account }` or `null` for the role default. */
  "ai_model.update",
  /** #1181: an org AI provider credential saved, its key replaced, or
   *  deleted; metadata `{ credentialId, name, provider }`, never a secret. */
  "ai_credential.create",
  "ai_credential.replace",
  "ai_credential.delete",
  // #674: a station's attached views / connector instances changed (ids only).
  "station.attachments.change",
  /** #1248: whose access a pin runs with changed; metadata `{ from, to }`,
   *  each `{ type, id }` (`id` null for each viewer). */
  "pin.definer.change",
  /** #1350: a period set created, edited or deleted; metadata `{ key, name,
   *  before?, after? }` with the full definitions, since an edit moves the
   *  dates of past periods. */
  "period_set.create",
  "period_set.update",
  "period_set.delete",
  /** #1349: an organization's unit created, edited or deleted; metadata
   *  `{ key, label, suffix, before? }`. */
  "unit.create",
  "unit.update",
  "unit.delete",
  "data.export",
  "data.delete",
  "data.bulk_delete",
  "data.bulk_update",
] as const;

export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export type AuditAction = z.infer<typeof AuditActionSchema>;

export const AuditOutcomeSchema = z.enum(["success", "failure"]);
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

export const AuditLogEntrySchema = CoreSchema.extend({
  organizationId: z.string(),
  /** The actor — the user who performed the action, or the system id for
   *  system-initiated events. Mirrors `createdBy` for user actions. */
  userId: z.string(),
  action: AuditActionSchema,
  /** What the action targeted (e.g. "organization", "connector_instance",
   *  "toolpack", "user"). Null for actions with no distinct target. */
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  outcome: AuditOutcomeSchema,
  /** The real client IP (requires `trust proxy`); null when unavailable
   *  (e.g. a login webhook that did not forward the end-user's IP). */
  sourceIp: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** A free-form structured detail bag. Mirrors the connector-instances
   *  `config` jsonb column for dual-schema compatibility. */
  metadata: z.record(z.string(), z.unknown()).nullable(),
});

export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export class AuditLogEntryModel extends CoreModel<AuditLogEntry> {
  get schema() {
    return AuditLogEntrySchema;
  }

  parse(): AuditLogEntry {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<AuditLogEntry> {
    return this.schema.safeParse(this._model);
  }
}

export class AuditLogEntryModelFactory extends ModelFactory<
  AuditLogEntry,
  AuditLogEntryModel
> {
  create(createdBy: string): AuditLogEntryModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new AuditLogEntryModel(baseModel.toJSON());
  }
}
