import {
  ConnectorDefinition,
  ColumnDefinition,
  ColumnDefinitionModelFactory,
  FileUploadConnectorDefinitionModelFactory,
  GoogleSheetsConnectorDefinitionModelFactory,
  MicrosoftExcelConnectorDefinitionModelFactory,
  RestApiConnectorDefinitionModelFactory,
  SandboxConnectorDefinitionModelFactory,
  TierModelFactory,
} from "@portalai/core/models";
import type { ColumnDataType, GeoRole } from "@portalai/core/models";
import {
  DATA_RESOURCE_TYPES,
  PUBLISHABLE_RESOURCE_TYPES,
  SHAREABLE_RESOURCE_TYPES,
  MEMBER_VIEW_PAGE_IDS,
  type PermissionEffect,
  type PermissionVerb,
  type PermissionResourceType,
  type PermissionCondition,
} from "@portalai/core/models";
import {
  ALWAYS_ENTITLED_PACKS,
  BuiltinToolpackSlugSchema,
  TIER_CATALOG_BY_SLUG,
} from "@portalai/core/registries";
import { DbClient } from "../db/index.js";
import { DbService } from "./db.service.js";
import { SystemUtilities } from "../utils/system.util.js";
import { logger } from "../utils/logger.util.js";
import {
  ConnectorTypesConfig,
  assertOfferedTypesConfigured,
} from "../config/connector-types.config.js";

interface SystemColumnDefinitionSpec {
  key: string;
  label: string;
  type: ColumnDataType;
  description: string;
  validationPattern: string | null;
  validationMessage: string | null;
  canonicalFormat: string | null;
  system: true;
  /** #316: coordinate-pair role; omitted (⇒ null) for every non-geo row. */
  geoRole?: GeoRole | null;
  /** #1349: a number column's decimal places and unit; omitted (⇒ null)
   *  for every other row. */
  scale?: number | null;
  unitCurrency?: string | null;
  unitBuiltin?: string | null;
}

/**
 * The org-level catalog of system column definitions.
 *
 * **Adding an entry here reaches new organizations only.**
 * `seedSystemColumnDefinitions` runs at org provisioning (and after a reset) —
 * nothing re-runs it for an organization that already exists. An entry added
 * without a backfill migration is therefore invisible to every existing org,
 * which is what happened to the #316 geospatial rows: they shipped with a
 * schema-only migration (`0077`) and stranded four app-dev orgs until #414
 * backfilled them in `0080_backfill-geospatial-column-definitions.sql`.
 *
 * So: a new entry ships with a data migration that inserts it for every
 * existing organization. Use `0080` as the template — it cross-joins
 * `organizations` and repeats the partial unique index's `WHERE deleted IS
 * NULL` in its `ON CONFLICT`, which is what makes it a safe no-op on orgs that
 * already hold the key.
 */
export const SYSTEM_COLUMN_DEFINITIONS: SystemColumnDefinitionSpec[] = [
  {
    key: "uuid",
    label: "UUID",
    type: "string",
    description: "Universally unique identifier",
    validationPattern:
      "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    validationMessage: "Must be a valid UUID",
    canonicalFormat: "lowercase",
    system: true,
  },
  {
    key: "string_id",
    label: "String ID",
    type: "string",
    description: "Alphanumeric string identifier",
    validationPattern: "^[A-Za-z0-9_\\-]+$",
    validationMessage:
      "Must contain only letters, numbers, hyphens, and underscores",
    canonicalFormat: "trim",
    system: true,
  },
  {
    key: "number_id",
    label: "Number ID",
    type: "number",
    description: "Numeric identifier",
    validationPattern: "^\\d+$",
    validationMessage: "Must be a whole number",
    canonicalFormat: null,
    system: true,
  },
  {
    key: "email",
    label: "Email",
    type: "string",
    description: "Email address",
    validationPattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
    validationMessage: "Must be a valid email address",
    canonicalFormat: "lowercase",
    system: true,
  },
  {
    key: "phone",
    label: "Phone",
    type: "string",
    description: "Phone number",
    validationPattern: "^\\+?[\\d\\s\\-().]+$",
    validationMessage: "Must be a valid phone number",
    canonicalFormat: "phone",
    system: true,
  },
  {
    key: "url",
    label: "Website",
    type: "string",
    description: "Website URL",
    validationPattern: "^https?://[^\\s]+$",
    validationMessage: "Must be a valid URL starting with http:// or https://",
    canonicalFormat: "lowercase",
    system: true,
  },
  {
    key: "name",
    label: "Name",
    type: "string",
    description: "Person or entity name",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "trim",
    system: true,
  },
  {
    key: "description",
    label: "Description",
    type: "string",
    description: "Free-text description",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "trim",
    system: true,
  },
  {
    key: "text",
    label: "Text",
    type: "string",
    description: "General-purpose text content",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "trim",
    system: true,
  },
  {
    key: "code",
    label: "Code",
    type: "string",
    description: "Short code or abbreviation",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "uppercase",
    system: true,
  },
  {
    key: "address",
    label: "Address",
    type: "string",
    description: "Physical or mailing address",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "trim",
    system: true,
  },
  {
    key: "status",
    label: "Status",
    type: "string",
    description: "Status indicator or label",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "lowercase",
    system: true,
  },
  {
    key: "tag",
    label: "Tag",
    type: "string",
    description: "Categorical tag or label",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: "lowercase",
    system: true,
  },
  {
    key: "integer",
    label: "Integer",
    type: "number",
    description: "Whole number without decimals",
    validationPattern: "^-?\\d+$",
    validationMessage: "Must be a whole number",
    canonicalFormat: null,
    scale: 0,
    system: true,
  },
  {
    key: "decimal",
    label: "Decimal",
    type: "number",
    description: "Number with decimal precision",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    scale: 2,
    system: true,
  },
  {
    key: "percentage",
    label: "Percentage",
    type: "number",
    description: "Percentage value",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    scale: 2,
    unitBuiltin: "percent",
    system: true,
  },
  {
    key: "currency",
    label: "Currency",
    type: "number",
    description: "Monetary amount with 2 decimal places",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    scale: 2,
    unitCurrency: "USD",
    system: true,
  },
  {
    key: "quantity",
    label: "Quantity",
    type: "number",
    description: "Count or measurable quantity",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    scale: 0,
    system: true,
  },
  {
    key: "boolean",
    label: "Boolean",
    type: "boolean",
    description: "True or false value",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "date",
    label: "Date",
    type: "date",
    description: "Calendar date",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "datetime",
    label: "Date & Time",
    type: "datetime",
    description: "Date and time with timezone",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "enum",
    label: "Enum",
    type: "enum",
    description: "Value from a predefined set of options",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "json_data",
    label: "JSON Data",
    type: "json",
    description: "Structured JSON object or value",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "array",
    label: "Array",
    type: "array",
    description: "Ordered list of values",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "reference",
    label: "Reference",
    type: "reference",
    description: "Reference to another entity record",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  {
    key: "reference_array",
    label: "Reference Array",
    type: "reference-array",
    description: "Multiple references to other entity records",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
  },
  // ── Geospatial (#316) ────────────────────────────────────────────
  {
    key: "geometry",
    label: "Geometry",
    type: "geometry",
    description: "PostGIS geometry (point, line, or polygon) in EPSG:4326",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
    // geometry is a type, not a role.
    geoRole: null,
  },
  {
    key: "latitude",
    label: "Latitude",
    type: "number",
    description: "Latitude in decimal degrees (WGS 84)",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
    geoRole: "lat",
  },
  {
    key: "longitude",
    label: "Longitude",
    type: "number",
    description: "Longitude in decimal degrees (WGS 84)",
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: true,
    geoRole: "lng",
  },
];

export class SeedService {
  async seed() {
    const { tx, commit, rollback } = await DbService.createTransactionClient();
    try {
      await this.seedTiers(tx);
      await this.seedConnectorDefinitions(tx);
      await commit();
    } catch (error) {
      await rollback();
      // Rethrow so every caller fails: `db/seed.ts` exits 1 and `db:upgrade`
      // reports UPGRADE FAILED (#948). Swallowing it let a broken seed exit 0.
      throw error;
    }
  }

  /**
   * Seed the default `standard` subscription tier — **bootstrap-only**
   * since #218: INSERTs when absent (the FK target `organizations.tier`
   * needs the row to exist), sourced from the declarative tier catalog
   * (`@portalai/core/registries` → `TIER_CATALOG`); when the row already
   * exists, seed writes NOTHING.
   *
   * Tier policy convergence is owned by `portalops tier apply` (#218) —
   * the catalog is the record of truth for every policy field, and the
   * env-local `stripe_price_id` is resolved from Stripe lookup keys there;
   * seed always inserts it null. The former seed-authoritative /
   * operator-authoritative convergence classes (#176/#214) are superseded.
   */
  async seedTiers(db: DbClient) {
    const existing = await DbService.repository.tiers.findBySlug(
      "standard",
      db
    );
    if (!existing) {
      const entry = TIER_CATALOG_BY_SLUG.get("standard");
      if (!entry) {
        // Catalog invariant — the bootstrap tier must be declared.
        throw new Error("tier catalog is missing the 'standard' entry");
      }
      const { stripeLookupKey: _lookupKey, ...policy } = entry;
      const standard = new TierModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          ...policy,
          builtinToolpacks: [...entry.builtinToolpacks],
          // Only apply — which can see this env's Stripe — writes price ids.
          stripePriceId: null,
          // #241: `cta` rides in via `...policy` (a catalog field now).
          // `description`/`visibleToOrganizationId` are operator/per-client
          // state, never catalog — always seeded null (like stripePriceId).
          description: null,
          visibleToOrganizationId: null,
        })
        .parse();
      await DbService.repository.tiers.createMany([standard], db);
    }
    await SeedService.warnOnUnlistedRegistrySlugs(db);
  }

  /**
   * #214 OQ2 (interim until #218): registry slugs that no live tier row
   * lists. A newly shipped built-in pack is fail-closed invisible until
   * tier rows allowlist it — this surfaces the forgotten-rollout case at
   * seed time (i.e. every deploy).
   */
  static async findUnlistedRegistrySlugs(db: DbClient): Promise<string[]> {
    const rows = await DbService.repository.tiers.findMany(undefined, {}, db);
    // #1050: the always-entitled packs reach every org whatever the rows say.
    const listed = new Set([
      ...rows.flatMap((r) => r.builtinToolpacks),
      ...ALWAYS_ENTITLED_PACKS,
    ]);
    return BuiltinToolpackSlugSchema.options.filter((s) => !listed.has(s));
  }

  private static async warnOnUnlistedRegistrySlugs(db: DbClient) {
    const unlisted = await SeedService.findUnlistedRegistrySlugs(db);
    if (unlisted.length > 0) {
      console.warn(
        `[seed] Built-in toolpack slug(s) not listed by any tier row: ${unlisted.join(", ")} — ` +
          "these packs are unavailable to every org until a tier allowlists them (#214)."
      );
    }
  }

  async seedConnectorDefinitions(db: DbClient) {
    // #1276: each type's is_active comes from CONNECTOR_TYPES, so an upgrade
    // applies a change and never re-activates a type the install left out.
    // The upsert overwrites is_active on every run; a bad value throws here
    // and the seed's transaction rolls back.
    const active = ConnectorTypesConfig.active();
    // #1362: an offered type missing a setting it needs fails the seed too,
    // so db:upgrade refuses before it changes a row.
    assertOfferedTypesConfigured(active);
    logger.info({ connectorTypes: [...active] }, "Seeding connector types");
    const connectors: ConnectorDefinition[] = [
      new SandboxConnectorDefinitionModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          slug: "sandbox",
          display: "Sandbox",
          category: "Built-in",
          authType: "none",
          isActive: active.has("sandbox"),
          configSchema: {},
          capabilityFlags: {
            sync: false,
            read: true,
            write: true,
            push: false,
          },
          version: "1.0.0",
        })
        .parse(),
      new FileUploadConnectorDefinitionModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          slug: "file-upload",
          display: "File Upload",
          category: "File-based",
          authType: "none",
          isActive: active.has("file-upload"),
          configSchema: {},
          capabilityFlags: {
            sync: false,
            read: true,
            write: true,
            push: false,
          },
          version: "1.0.0",
        })
        .parse(),
      // Phase C flipped this on once the workflow shell + interpret/commit
      // wiring landed. Phase A originally seeded `isActive: false` to keep
      // the UI from showing an unfinished connector.
      new GoogleSheetsConnectorDefinitionModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          slug: "google-sheets",
          display: "Google Sheets",
          category: "File-based",
          authType: "oauth2",
          isActive: active.has("google-sheets"),
          configSchema: {},
          capabilityFlags: {
            sync: true,
            read: true,
            write: false,
            push: false,
          },
          version: "1.0.0",
        })
        .parse(),
      // Phase C flipped this on once the workflow shell + interpret/commit
      // wiring landed. Phase A originally seeded `isActive: false` to keep
      // the UI from showing an unfinished connector.
      new MicrosoftExcelConnectorDefinitionModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          slug: "microsoft-excel",
          display: "Microsoft 365 Excel",
          category: "File-based",
          authType: "oauth2",
          isActive: active.has("microsoft-excel"),
          configSchema: {},
          capabilityFlags: {
            sync: true,
            read: true,
            write: false,
            push: false,
          },
          version: "1.0.0",
        })
        .parse(),
      new RestApiConnectorDefinitionModelFactory()
        .create(SystemUtilities.id.system)
        .update({
          slug: "rest-api",
          display: "API",
          category: "API",
          // Phase 2 widens the auth surface to four user-selectable
          // modes (none, apiKey, bearer, basic). The `authType` here
          // is a free-text label shown on the connector card; "multi"
          // signals that the actual mode is chosen per-instance in
          // the BasicsStep dropdown.
          authType: "multi",
          isActive: active.has("rest-api"),
          configSchema: {},
          capabilityFlags: {
            sync: true,
            read: true,
            write: false,
            push: false,
          },
          version: "0.1.0",
        })
        .parse(),
    ];

    await DbService.repository.connectorDefinitions
      .upsertManyBySlug(connectors, db)
      .catch((error) => {
        console.error("Error upserting connector definitions:", error);
        throw error; // Rethrow to trigger rollback
      });
  }

  /**
   * Seeds the system column definitions for one organization.
   *
   * Idempotent, but not because ids are derived — each call mints a fresh v4
   * id and `upsertByKey` conflicts on `(organization_id, key)`, so a re-seed
   * updates the existing row and the original id survives. (An earlier version
   * of this comment claimed deterministic v5 UUIDs; it never did that.)
   *
   * Only reaches the org it is given, and is only called at provisioning — see
   * the note on {@link SYSTEM_COLUMN_DEFINITIONS} for why a new entry needs a
   * backfill migration to reach organizations that already exist.
   */
  async seedSystemColumnDefinitions(organizationId: string, db: DbClient) {
    const factory = new ColumnDefinitionModelFactory();

    const definitions: ColumnDefinition[] = SYSTEM_COLUMN_DEFINITIONS.map(
      (spec) => {
        return factory
          .create(SystemUtilities.id.system)
          .update({
            id: SystemUtilities.id.v4.generate(),
            organizationId,
            ...spec,
            // spec.geoRole is optional; the model requires the key (nullable).
            geoRole: spec.geoRole ?? null,
            scale: spec.scale ?? null,
            unitCurrency: spec.unitCurrency ?? null,
            unitBuiltin: spec.unitBuiltin ?? null,
            unitOrgUnitId: null,
          })
          .parse();
      }
    );

    for (const def of definitions) {
      await DbService.repository.columnDefinitions.upsertByKey(def, db);
    }
  }

  /**
   * Seeds the RBAC system roles + policies for one organization (#598).
   *
   * The three immutable system roles (`owner`/`admin`/`member`) and their
   * policies (`FullAccess`/`AdminAccess`/`MemberAccess`) — the data-driven
   * equivalent of #576's hardcoded switch. `owner` = FullAccess (`allow * *`);
   * `admin` = FullAccess minus billing-manage + org-delete (deny wins);
   * `member` = read/write your own data objects + read system-provisioned ones
   * (the ownership condition, D6). Resolution maps `organization_users.role` →
   * the role of the same name → its attached policy.
   *
   * Deterministic ids (`sys{role,pol,stmt,att}:<org>:…`) — the SAME scheme the
   * existing-org backfill migration uses, so the two provisioning paths never
   * collide. Idempotent: an early return when the owner role already exists
   * (only reached at provisioning / after a reset — an existing org gets these
   * from the paired backfill migration, per the note on backfills above).
   */
  async seedRbacSystemPolicies(organizationId: string, db: DbClient) {
    const repo = DbService.repository;
    if (await repo.roles.findByName(organizationId, "owner", db)) return;

    const actor = SystemUtilities.id.system;
    const audit = {
      created: Date.now(),
      createdBy: actor,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    const roleId = (name: string) => `sysrole:${organizationId}:${name}`;
    const policyId = (name: string) => `syspol:${organizationId}:${name}`;

    for (const name of ["owner", "admin", "member"] as const) {
      await repo.roles.create(
        {
          id: roleId(name),
          organizationId,
          name,
          // System role names are already slugs (#622).
          slug: name,
          kind: "system",
          ...audit,
        },
        db
      );
    }

    for (const spec of SEED_SYSTEM_POLICIES) {
      await repo.permissionPolicies.create(
        {
          id: policyId(spec.name),
          organizationId,
          name: spec.name,
          kind: "system",
          description: spec.description,
          ...audit,
        },
        db
      );
      for (const s of spec.statements) {
        await repo.permissionStatements.create(
          {
            // Instance grants append `:<resourceId>` so two that differ only by
            // id don't collide; class-level grants keep the historical key
            // (byte-identical to what 0102/0106 backfilled), so existing ids are
            // undisturbed (#630).
            id: `sysstmt:${organizationId}:${spec.name}:${s.effect}:${s.verb}:${s.resourceType}:${s.condition ?? "none"}${s.resourceId != null ? `:${s.resourceId}` : ""}`,
            organizationId,
            policyId: policyId(spec.name),
            effect: s.effect,
            verb: s.verb,
            resourceType: s.resourceType,
            resourceId: s.resourceId ?? null,
            condition: s.condition,
            ...audit,
          },
          db
        );
      }
      await repo.policyAttachments.create(
        {
          id: `sysatt:${organizationId}:${spec.role}`,
          organizationId,
          policyId: policyId(spec.name),
          principalType: "role",
          principalId: roleId(spec.role),
          ...audit,
        },
        db
      );
    }
  }
}

/** A system-policy statement spec (the seed's source of truth; the backfill
 *  migration mirrors these rows). */
interface SeedStatement {
  effect: PermissionEffect;
  verb: PermissionVerb;
  resourceType: PermissionResourceType;
  condition: PermissionCondition | null;
  /** null/omitted = class-level (`type:*`); set = a specific instance (e.g. a
   *  `page` id for a `view page:<id>` nav grant, #630). Threaded into the
   *  deterministic id so two instance grants that differ only by id never
   *  collide. */
  resourceId?: string | null;
}

/**
 * The three system policies as data (#598). `AdminAccess` is `allow * *` plus
 * two deny carve-outs (a boundary exception — deny wins); `MemberAccess` is the
 * ownership grant over each data object type. Reproduces the #576 switch exactly
 * (switch-parity is the slice-3 gate).
 */
export const SEED_SYSTEM_POLICIES: {
  name: string;
  role: string;
  description: string;
  statements: SeedStatement[];
}[] = [
  {
    name: "FullAccess",
    role: "owner",
    description: "Full access to the organization.",
    statements: [
      { effect: "allow", verb: "*", resourceType: "*", condition: null },
    ],
  },
  {
    name: "AdminAccess",
    role: "admin",
    description:
      "Everything except billing management and organization deletion.",
    statements: [
      { effect: "allow", verb: "*", resourceType: "*", condition: null },
      {
        effect: "deny",
        verb: "manage",
        resourceType: "billing",
        condition: null,
      },
      { effect: "deny", verb: "delete", resourceType: "org", condition: null },
    ],
  },
  {
    name: "MemberAccess",
    role: "member",
    description:
      "Read and write the objects you create; read system-provisioned defaults.",
    statements: [
      // #845: every member may see and share with any group or role; an
      // admin hides one with `deny read group:<id>` / `role:<id>`. Existing
      // orgs get these from 0154.
      { effect: "allow", verb: "read", resourceType: "group", condition: null },
      { effect: "allow", verb: "read", resourceType: "role", condition: null },
      // A member fully controls the data objects they create — read + write +
      // **delete** their own (#630 extends delete from the shareable subset to
      // every data type), plus read of system-provisioned defaults. The
      // `delete` id is deterministic, so moving station/pin's delete here from
      // the shareable block below produces the same rows the 0106 backfill did.
      ...DATA_RESOURCE_TYPES.flatMap((rt): SeedStatement[] => [
        {
          effect: "allow",
          verb: "read",
          resourceType: rt,
          condition: "created_by_caller",
        },
        {
          effect: "allow",
          verb: "write",
          resourceType: rt,
          condition: "created_by_caller",
        },
        {
          effect: "allow",
          verb: "delete",
          resourceType: rt,
          condition: "created_by_caller",
        },
        {
          effect: "allow",
          verb: "read",
          resourceType: rt,
          condition: "created_by_system",
        },
      ]),
      // #621: a member can additionally **share** the shareable objects they
      // create (station/pin). Owner/admin already hold this via `* *`. (Existing
      // orgs got the original delete+share via the 0106 backfill; the non-
      // shareable data-type deletes are backfilled by 0111.)
      ...SHAREABLE_RESOURCE_TYPES.flatMap((rt): SeedStatement[] => [
        {
          effect: "allow",
          verb: "share",
          resourceType: rt,
          condition: "created_by_caller",
        },
      ]),
      // #1248: and choose whose access the pins they create run with.
      // Existing orgs get it from the member-publish-pin backfill.
      ...PUBLISHABLE_RESOURCE_TYPES.map(
        (rt): SeedStatement => ({
          effect: "allow",
          verb: "publish",
          resourceType: rt,
          condition: "created_by_caller",
        })
      ),
      // #630: jobs are readable by everyone (indirectly triggered, never directly
      // edited) — unconditional class-level read so a member's Jobs list shows
      // every job, not just their own.
      { effect: "allow", verb: "read", resourceType: "job", condition: null },
      // #832: members read the platform-seeded column-definition catalog, as
      // they read other system-provisioned objects, so the agent can map an
      // entity they write. Admin-created definitions still need a grant.
      // Existing orgs get it via the 0129 backfill.
      {
        effect: "allow",
        verb: "read",
        resourceType: "column_definition",
        condition: "created_by_system",
      },
      // #630: nav page visibility (Decision A) — members see Stations / Pinned /
      // Jobs (Dashboard is un-gated). The admin pages carry no member grant.
      // Existing orgs get these four via the 0110 backfill.
      ...MEMBER_VIEW_PAGE_IDS.map(
        (id): SeedStatement => ({
          effect: "allow",
          verb: "view",
          resourceType: "page",
          resourceId: id,
          condition: null,
        })
      ),
    ],
  },
];
