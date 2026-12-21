import { z } from "zod";
import { OrganizationSchema } from "../models/organization.model.js";
import { OrgRoleSchema } from "../models/organization-user.model.js";
import {
  CapabilityMapSchema,
  PagePermissionMapSchema,
  ResourcePermissionMapSchema,
} from "../models/permission.model.js";
import { nameField } from "./text-limits.contract.js";
import {
  canonicalTimeZone,
  isValidIanaTimeZone,
} from "../utils/time-zone.util.js";

/**
 * Response payload for the caller's current organization (#576/#620).
 * - `roles` — the caller's roles in the org (display), from the `user_role` join.
 * - `capabilities` — the server-computed app-action gating map.
 * - `pagePermissions` — per-nav-page `view` map; the FE gates nav + route
 *   redirects on it (#630).
 * - `resourcePermissions` — class-level `{read,write,delete}` per object type,
 *   for coarse affordances (#630); per-object interactability stays a per-object
 *   check.
 */
export const OrganizationGetResponseSchema = z.object({
  organization: OrganizationSchema,
  roles: z.array(OrgRoleSchema),
  /** The caller's custom group names in this org (#622) — displayed on the
   *  profile; empty unless the org authors groups. Defaulted so pre-#622
   *  callers/fixtures still parse. */
  groups: z.array(z.string()).default([]),
  capabilities: CapabilityMapSchema,
  /** #630 — the server always returns these; optional so pre-#630 callers/
   *  fixtures still parse. The FE fail-closes on an absent map. */
  pagePermissions: PagePermissionMapSchema.optional(),
  resourcePermissions: ResourcePermissionMapSchema.optional(),
});

export type OrganizationGetResponse = z.infer<
  typeof OrganizationGetResponseSchema
>;

/**
 * Request body for DELETE /api/organization/:id — the server-verified
 * type-to-confirm gate (#197). The route rejects unless `confirmationName`
 * matches the organization's name (trim-exact, case-sensitive).
 */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const OrganizationDeleteRequestSchema = z
  .object({
    confirmationName: z.string().min(1),
  })
  .strict();

export type OrganizationDeleteRequest = z.infer<
  typeof OrganizationDeleteRequestSchema
>;

/**
 * Response payload for a successful organization deletion — the id of the
 * deleted (tombstoned) organization.
 */
export const OrganizationDeleteResponseSchema = z.object({
  id: z.string(),
});

export type OrganizationDeleteResponse = z.infer<
  typeof OrganizationDeleteResponseSchema
>;

/**
 * An organization's name: trimmed, 1–120 characters, one line. A line break
 * would make the org undeletable from the UI: the delete confirmation is a
 * single-line field that can't hold one.
 */
export const organizationNameField = () =>
  nameField().regex(/^[^\r\n]*$/, "Name can't contain line breaks");

/** The most synthesized `transactions` rows `portalai demo create` loads. */
export const DEMO_MAX_ROWS = 10_000_000;

/**
 * `portalai demo create`'s inputs (#1035), checked by the CLI before anything
 * runs and again by apps/api's `db:demo:create` script, which can be run
 * directly. `rows` arrives as the flag's text.
 */
export const DemoOrganizationCreateInputSchema = z
  .object({
    name: organizationNameField(),
    rows: z
      .string()
      .regex(/^\d+$/, "--rows must be a whole number")
      .transform(Number)
      .pipe(
        z.number().max(DEMO_MAX_ROWS, `--rows must be at most ${DEMO_MAX_ROWS}`)
      ),
  })
  .strict();

export type DemoOrganizationCreateInput = z.infer<
  typeof DemoOrganizationCreateInputSchema
>;

/**
 * Request body for PATCH /api/organization/:id (#907): a rename, a time zone
 * (#1407), or both, which need `org.write`. #1114 removed
 * `defaultStationId`.
 */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const OrganizationUpdateRequestSchema = z
  .object({
    name: organizationNameField().optional(),
    /** The IANA zone the org's calendars, periods and "today" follow. */
    timezone: z
      .string()
      .refine(isValidIanaTimeZone, {
        message: "Choose a time zone from the list",
      })
      // Stored by its canonical name: an alias Postgres doesn't know would
      // fail the org's every SQL session.
      .overwrite((tz) => canonicalTimeZone(tz) ?? tz)
      .describe("An IANA time zone, such as America/New_York or UTC.")
      .optional(),
  })
  .strict()
  .refine((body) => body.name !== undefined || body.timezone !== undefined, {
    message: "Nothing to update",
  });

export type OrganizationUpdateRequest = z.infer<
  typeof OrganizationUpdateRequestSchema
>;

/** Response payload for a successful organization update — the updated row. */
export const OrganizationUpdateResponseSchema = z.object({
  organization: OrganizationSchema,
});

export type OrganizationUpdateResponse = z.infer<
  typeof OrganizationUpdateResponseSchema
>;

/**
 * Set-the-set request for `PUT /organization/members/:userId/roles` (#620,
 * extended #622) — the desired **complete** role set for a member, addressed by
 * **slug** (system + custom; the endpoint diffs against the member's current
 * roles and adds/removes to match). `.min(1)` is the ≥1-role guard at the schema
 * edge; the service additionally requires ≥1 *system* role.
 */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const MemberRolesSetRequestSchema = z
  .object({
    roleSlugs: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type MemberRolesSetRequest = z.infer<typeof MemberRolesSetRequestSchema>;

/** Response for a successful set-roles — the member's resulting role set (its
 *  system role names + the complete slug set, #622). */
export const MemberRolesSetResponseSchema = z.object({
  member: z.object({
    userId: z.string(),
    roles: z.array(OrgRoleSchema),
    roleSlugs: z.array(z.string()),
  }),
});

export type MemberRolesSetResponse = z.infer<
  typeof MemberRolesSetResponseSchema
>;
