import { z } from "zod";
import { PolicyPrincipalTypeSchema } from "../models/permission.model.js";

/**
 * Wire contracts for RBAC object grants + sharing (#621). A "share" is authored
 * as one or two `permission_grants` rows (`read` → `{read}`, `read-write` →
 * `{read, write}`); the API groups those verb-rows back into one
 * {@link GrantView} per (principal, resource). Grants are only ever over
 * shareable objects (`station` | `pin` | `curated_view`).
 */

/** The two share levels the dialog offers. `read-write` never conveys delete. */
export const GrantAccessSchema = z.enum(["read", "read-write"]);
export type GrantAccess = z.infer<typeof GrantAccessSchema>;

/** The shareable object types (#621) — mirrors `SHAREABLE_RESOURCE_TYPES`. */
export const ShareResourceTypeSchema = z.enum([
  "station",
  "pin",
  "curated_view",
]);
export type ShareResourceType = z.infer<typeof ShareResourceTypeSchema>;

/** Who a share targets: a specific org member, "the team" (→ role:member),
 *  an org group, or a role (#845). A group or role must be one the sharer
 *  can read. */
export const ShareGranteeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string() }).strict(),
  z.object({ type: z.literal("team") }).strict(),
  z.object({ type: z.literal("group"), groupId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("role"), roleId: z.string().min(1) }).strict(),
]);
export type ShareGrantee = z.infer<typeof ShareGranteeSchema>;

/** `GET /api/grants/grantees` — who the caller may share with (#845): the
 *  team, members, and the groups and roles they can read, matched by name. */
export const ShareGranteeSearchRequestQuerySchema = z.object({
  q: z.string().max(120).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ShareGranteeSearchRequestQuery = z.infer<
  typeof ShareGranteeSearchRequestQuerySchema
>;

/** One grantee the caller may pick. */
export const ShareGranteeOptionSchema = z.object({
  grantee: ShareGranteeSchema,
  /** "The team", a member's email (else name), or a group's or role's name. */
  label: z.string(),
});
export type ShareGranteeOption = z.infer<typeof ShareGranteeOptionSchema>;

export const ShareGranteeSearchResponseSchema = z.object({
  options: z.array(ShareGranteeOptionSchema),
});
export type ShareGranteeSearchResponse = z.infer<
  typeof ShareGranteeSearchResponseSchema
>;

/** `GET /api/grants` — who `resourceId` is shared with (#745: one schema, so
 *  a missing id and a bad type fail the same way). */
export const GrantListRequestQuerySchema = z.object({
  resourceType: ShareResourceTypeSchema,
  resourceId: z.string().min(1),
});
export type GrantListRequestQuery = z.infer<typeof GrantListRequestQuerySchema>;

/** #1173: the access a conditional share expects the principal to hold now,
 *  "none" for no share. */
export const ExpectedAccessSchema = z.enum(["read", "read-write", "none"]);
export type ExpectedAccess = z.infer<typeof ExpectedAccessSchema>;

/** `details` of a 409 GRANT_SHARE_CHANGED: the principal's access now. */
export const GrantShareChangedDetailsSchema = z.object({
  currentAccess: ExpectedAccessSchema,
});
export type GrantShareChangedDetails = z.infer<
  typeof GrantShareChangedDetailsSchema
>;

/** `POST /api/grants` — share `resourceId` with `grantee` at `access`. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const ShareGrantRequestSchema = z
  .object({
    resourceType: ShareResourceTypeSchema,
    resourceId: z.string().min(1),
    grantee: ShareGranteeSchema,
    access: GrantAccessSchema,
    /** #1173: share only if the principal's current access is this; else
     *  409 GRANT_SHARE_CHANGED and nothing is written. An undo sends it, so
     *  it never overwrites a change someone made after the share it undoes. */
    expectedAccess: ExpectedAccessSchema.optional().describe(
      "Only when undoing: the access your own earlier share set (read, read-write, or none). The change is refused if the grantee's access has changed since."
    ),
  })
  .strict();
export type ShareGrantRequest = z.infer<typeof ShareGrantRequestSchema>;

/** One share as the UI sees it — verb-rows grouped per (principal, resource).
 *  `id` is a representative grant-row id; `DELETE /api/grants/:id` revokes the
 *  whole share (every verb row of that principal on the object). */
export const GrantViewSchema = z.object({
  id: z.string(),
  principalType: PolicyPrincipalTypeSchema,
  principalId: z.string(),
  /** Display label: the member's email or name, "The team", a group's or
   *  role's name, "Hidden group"/"Hidden role" when the caller can't read
   *  it, or "Removed group"/"Removed role" when it no longer exists (#845). */
  principalLabel: z.string(),
  access: GrantAccessSchema,
});
export type GrantView = z.infer<typeof GrantViewSchema>;

/** The share a `POST /api/grants` replaced, or null when the principal had
 *  none on the object (#1161). A share replaces the principal's earlier
 *  share, so undoing one means re-sharing at this access, not revoking. */
export const ShareGrantReplacedSchema = z.object({ access: GrantAccessSchema });
export type ShareGrantReplaced = z.infer<typeof ShareGrantReplacedSchema>;

/** `POST /api/grants` response — the created/updated share, and what it
 *  replaced. */
export const ShareGrantResponseSchema = z.object({
  grant: GrantViewSchema,
  replaced: ShareGrantReplacedSchema.nullable(),
});
export type ShareGrantResponse = z.infer<typeof ShareGrantResponseSchema>;

/** `GET /api/grants?resourceType&resourceId` response — who it's shared with. */
export const GrantListResponseSchema = z.object({
  grants: z.array(GrantViewSchema),
});
export type GrantListResponse = z.infer<typeof GrantListResponseSchema>;
