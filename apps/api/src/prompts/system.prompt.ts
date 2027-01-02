import type { OrgRole, SystemToolSlug } from "@portalai/core/models";
import {
  BUILTIN_TOOLPACK_BY_SLUG,
  BuiltinToolpackSlugSchema,
  isBuiltinToolpackSlug,
  stationDataSetup,
  usesStationData,
  type BuiltinToolpackSlug,
} from "@portalai/core/registries";
import {
  describeStationAttachmentGaps,
  STATION_ATTACHMENT_NO_ACCESS_ACTION,
  type StationAttachmentCounts,
} from "@portalai/core/content";

import type {
  EntitySchema,
  EntityGroupContext,
} from "../services/analytics.service.js";
import type { ResolvedCapabilities } from "../utils/resolve-capabilities.util.js";
import type { CustomPackSummary } from "../services/entitlement.service.js";

/**
 * Connector instance attached to this station — surfaced in the
 * system prompt so the agent has a static reference for any tool
 * call that takes a `connectorInstanceId` (today: `connector_entity_create`).
 *
 * These are configuration: they don't change during a portal session,
 * so the static prompt is the right home (versus the meta views in
 * portal-sql.service.ts, which exist because their data DOES change
 * mid-session).
 *
 * `name` + `display` are user-supplied labels; `slug` is the
 * connector-definition machine name (`rest-api`, `file-upload`, …).
 * Sensitive fields (config, credentials) are never surfaced here.
 */
export interface ConnectorInstanceContext {
  id: string;
  name: string;
  /** Human-readable connector type, e.g. "REST API". */
  display: string;
  /** Machine slug, e.g. "rest-api". */
  slug: string;
  /** #824: whether this connector allows writes (definition ceiling ∩
   *  instance flags). With none writable, the entity write tools are withheld
   *  and the prompt says why. */
  writable: boolean;
  /** #1276: whether the install offers this connector's type. When it
   *  doesn't, the connection is read-only and can't be synced. */
  active: boolean;
}

/**
 * The prompting user (#1100): who the agent is talking to, from their live
 * membership in the session's organization, in `member_list`'s shape. Says
 * who they are, never what they may do; the server checks every call.
 */
export interface CallerIdentity {
  userId: string;
  name: string | null;
  email: string | null;
  /** System roles in this organization. */
  roles: OrgRole[];
  /** Every role slug they hold here, system and custom. */
  roleSlugs: string[];
}

export interface StationContext {
  stationId: string;
  stationName: string;
  /** #1100: the prompting user; built per turn with the rest. */
  caller?: CallerIdentity;
  entities: EntitySchema[];
  entityGroups: EntityGroupContext[];
  /**
   * #674: how many views and connectors are attached, and how many the caller
   * can read. Drives the empty-station lines through
   * `describeStationAttachmentGaps` (shared with the UI and platform_help).
   */
  attachments: StationAttachmentCounts;
  /**
   * The packs whose tools actually EXIST in this session: the station's
   * configured packs ∩ the org tier's entitlements (#284).
   *
   * Named for the distinction on purpose. This field used to be `toolPacks`
   * carrying the *configured* set, while `buildAnalyticsTools` built tools
   * from the entitled subset — so the prompt described tools that had been
   * stripped from the same session, and the agent was told it could write
   * entities with no tool to do it. Anything gated on capability must gate
   * on this list.
   */
  effectiveToolPacks: string[];
  /**
   * Configured but excluded by the org's plan (#284). Drives the plan-limit
   * guidance: the agent can tell "your plan doesn't include this" apart from
   * "this station doesn't have it", and never presents a plan limit as a
   * missing product capability.
   */
  unentitledToolPacks: string[];
  /**
   * #848: built-in packs the plan includes that this station is NOT
   * configured with. Named in "Station Scope" so the agent can say which pack
   * a request needs and point at a station that has it. Absent or empty
   * renders no list.
   */
  otherPlanToolPacks?: string[];
  /**
   * Org-registered (webhook) toolpacks attached to this station (#306).
   *
   * Kept separate from `effectiveToolPacks` deliberately: that list is typed
   * to built-in slugs and is what `PACK_PROMPT_SECTIONS` and the capability
   * gates key off, so a custom pack cannot live in it. Empty when the org's
   * tier excludes custom toolpacks — their tools aren't constructed then, so
   * naming them would describe nothing.
   */
  customToolPacks?: CustomPackSummary[];
  /**
   * #1045: names of the custom packs attached to this station that the plan
   * excludes. Their tools don't exist in the session and they are not in
   * `customToolPacks`; they are named in "Not Included In This Plan" so the
   * agent can say the plan is why. Absent or empty names nothing.
   */
  excludedCustomToolPacks?: string[];
  entityCapabilities?: Record<string, ResolvedCapabilities>;
  /** Attached connector instances; rendered when the entity_management
   *  pack is enabled so the agent knows what to pass for
   *  `connectorInstanceId`. Empty array is fine (no entity-mgmt tool
   *  call possible). */
  connectorInstances?: ConnectorInstanceContext[];
  /** #824: whether any connector the station reaches, attached directly or
   *  through its views, allows writes. Computed from the same
   *  `resolveStationCapabilities` the write gate uses, so the prompt says
   *  writes are off exactly when the gate withheld the write tools. */
  stationWritable?: boolean;
  /** #615: whether `GEOCODING_API_KEY` is configured — the same condition
   *  `buildAnalyticsTools` uses to construct `geocode` / `bulk_geocode_records`.
   *  The GIS section names those tools only when they exist in this session. */
  geocodingAvailable?: boolean;
  /** IANA timezone for the org owning this portal. Always present;
   *  resolved at session start and falls back to "UTC" if the stored
   *  value isn't a recognized IANA name. The system prompt names it so
   *  the agent can resolve relative time expressions against the org's
   *  local clock without a tool round-trip just for the timezone. */
  organizationTimezone: string;
  /** #1407: the zone of the browser that sent this turn's message, when it
   *  sent one (validated). The agent states the asker's times in it. */
  viewerTimezone?: string;
}

// ── The declared capability surface (#284) ────────────────────────────
//
// Everything the prompt says the agent CAN DO is declared here, per pack, and
// emitted only for packs in `effectiveToolPacks`. That is the mechanism behind
// "the agent can never claim a capability it doesn't have":
//
//  - the `Record<BuiltinToolpackSlug, …>` is exhaustive, so adding a slug to
//    the registry fails `type-check` until it declares an entry (`render: []`
//    is a legal, explicit "this pack needs no guidance");
//  - the cross-cutting prose (role intro, Response Style, the
//    interpretive-tools sentence) is ASSEMBLED from these fields instead of
//    hardcoding a list that silently outlives a re-tier;
//  - a guard test renders the prompt with each slug in and out of the
//    effective set and asserts `markers` appear iff the pack is effective.
//
// Before this, only 3 of 7 slugs gated anything and the cross-cutting prose
// named charts, forecasts, regressions, `hypothesis_test`, `web_search` and
// `resolve_identity` unconditionally — which is how a standard-tier agent came
// to offer visualization it had no tool for.
//
// Re-tiering a pack in `tier-catalog.ts` therefore changes what the agent
// claims with no edit here.

interface PackPromptSection {
  /**
   * Verb phrase for the role intro's capability list ("render
   * visualizations"). Must be pairwise distinct and non-substring across
   * packs — the guard test compares strings, and it pins that invariant.
   */
  capability: string;
  /** Request shapes for the routing bullet's parenthetical ("a chart"). */
  requestShapes: string[];
  /** Rendered-block nouns for Response Style ("charts"). */
  blocks: string[];
  /** Tools whose output needs an interpretive sentence ("hypothesis_test"). */
  interpretiveTools: string[];
  /**
   * Strings that must appear in the prompt iff this pack is effective — the
   * guard test's assertion set. A pack with no guidance block still declares
   * its capability phrase here, since that phrase is itself a claim.
   */
  markers: string[];
  /** The pack's guidance block. `[]` when the pack needs none. */
  render: (ctx: StationContext) => string[];
}

/**
 * Is SQL authoring available? `sql_query` (data_query) and `visualize_d3`
 * (#269) both take SQL, so the shared authoring guidance is gated on the
 * union — it belongs to neither pack and is deliberately absent from both
 * `markers` sets.
 */
/**
 * #1370: whether a companion system tool is built for this station: some tool
 * in an effective pack declares it. The same rule `buildCompanions` applies,
 * so the prompt never names a tool the session lacks.
 */
function companionAvailable(
  ctx: StationContext,
  slug: SystemToolSlug
): boolean {
  return ctx.effectiveToolPacks.some((packSlug) =>
    isBuiltinToolpackSlug(packSlug)
      ? BUILTIN_TOOLPACK_BY_SLUG[packSlug].tools.some((t) =>
          t.capability.companions?.includes(slug)
        )
      : false
  );
}

function sqlAuthoringAvailable(ctx: StationContext): boolean {
  return (
    ctx.effectiveToolPacks.includes("data_query") ||
    ctx.effectiveToolPacks.includes("visualize")
  );
}

/**
 * The GIS section's address-to-geometry paragraph (#615). It names only the
 * geocoding tools this session actually has: both need `GEOCODING_API_KEY`.
 *
 * #1232: this is in the stable part, so it reads only the deployment's
 * geocoding setting. `bulk_geocode_records` also depends on the station (it
 * writes, so the write gate withholds it on a read-only station): it is
 * described per station by {@link stationGeocodingGuidance}, in the variable
 * part.
 */
function geocodingGuidance(ctx: StationContext): string[] {
  const neverFabricate =
    "**Never fabricate coordinates** — if geocoding returns a typed error " +
    "(provider down, address unresolved), relay it; do not guess a location.";
  if (ctx.geocodingAvailable !== true) {
    return [
      "When the rows carry **addresses but no coordinates**, they can't be " +
        "geocoded in this session: no geocoding tool is available. Map only " +
        "rows that already carry geometry or coordinates, and tell the user " +
        "the rest have none. " +
        neverFabricate,
    ];
  }
  return [
    "When the rows carry **addresses but no coordinates**, turn them into " +
      "geometry before mapping with **`geocode`** for a single address " +
      "(→ `{lat, lng}`, a repeat is cache-served and free). Whether a whole " +
      "column can be geocoded here is under Geocoding On This Station. " +
      neverFabricate,
  ];
}

/**
 * The per-station half of the geocoding guidance (#615, #1232): whether
 * `bulk_geocode_records` exists in this session. Rendered in the variable
 * part when the session has the gis pack and geocoding is configured.
 */
function stationGeocodingGuidance(ctx: StationContext): string[] {
  if (
    !ctx.effectiveToolPacks.includes("gis") ||
    ctx.geocodingAvailable !== true
  )
    return [];
  const body =
    ctx.stationWritable === false
      ? "Geocoding a whole column isn't available here, because no " +
        "connector this station reaches allows writes: geocode addresses " +
        "one at a time with `geocode`."
      : "To geocode a whole entity column, use **`bulk_geocode_records`**: " +
        "it writes a GeoJSON Point column as a background job. It is " +
        "**expensive** — the first call is rejected with a cost; surface it " +
        "to the user and only retry with `acknowledgeCost: true` after they " +
        "reply.";
  return ["## Geocoding On This Station", "", body, ""];
}

/**
 * #848: what each pack is mainly for, as told to a user whose station doesn't
 * have it. Printed in "Station Scope" beside the pack's display name for the
 * packs in `otherPlanToolPacks`.
 *
 * These are deliberately NOT the `capability` phrases below. Those are
 * `markers`, and the #284 guard asserts a marker appears only when its pack is
 * effective; this list names packs the session does not have. A guard test
 * asserts no phrase here contains a marker.
 *
 * A phrase is a hint for naming the right pack, not a boundary: packs overlap
 * (a views station shares views, a charts station answers questions about
 * entity data), so the section tells the agent its own tools come first. Keep
 * each phrase to what only that pack does.
 */
/**
 * #1161: a share replaces the principal's earlier share, so an "undo" that
 * revoked the new grant left the person with no access. The share tools
 * return `replaced`; the agent restores it. #1173: the undo is conditional
 * on the share it undoes still holding (`expectedAccess`, server-enforced),
 * and a refusal stops it. Rendered once, after the pack sections, when
 * either the access or the view pack is effective, since either can share.
 */
const SHARE_UNDO_RULE =
  "A share **replaces** the principal's earlier share on that object. " +
  "`grant_share` and `curated_view_share` return `replaced`: the access the " +
  "principal had before (null when they had none). To undo a share, use it: " +
  "if `replaced` names an access level, share again at that level, passing " +
  "`expectedAccess` set to the access your share set; revoke only when " +
  '`replaced` is null (`curated_view_share` with access "none" and ' +
  "`expectedAccess`, or `grant_revoke` with your share's grant id). Revoking " +
  "a share that replaced earlier access leaves the person with none. If the " +
  "undo is refused with `GRANT_SHARE_CHANGED`, or the revoke with " +
  "`GRANT_NOT_FOUND`, someone changed the share after yours: tell the person " +
  "what it is now, and don't retry or look it up again unless they ask. " +
  "Pass `expectedAccess` only when undoing.";

export const PACK_ELSEWHERE: Record<BuiltinToolpackSlug, string> = {
  data_query: "SQL queries on entity data",
  visualize: "charts",
  gis: "maps and geocoding",
  statistics: "statistical tests",
  regression: "regressions and forecasts",
  web_search: "looking things up on the web",
  entity_management: "creating and changing entities and their records",
  rbac_management:
    "roles, policies and groups, member assignments, and sharing stations and pins",
  view_management:
    "creating and sharing curated views and attaching them to stations",
  help: "answering questions about how Portals works, with links into Help",
  member_management:
    "inviting and removing members, invitations and seat usage",
  tag_management:
    "creating, editing and deleting tags and adding or removing them on objects",
};

export const PACK_PROMPT_SECTIONS: Record<
  BuiltinToolpackSlug,
  PackPromptSection
> = {
  data_query: {
    capability: "query and read data",
    requestShapes: ["a query"],
    blocks: ["data tables"],
    interpretiveTools: ["resolve_identity"],
    markers: ["query and read data", "resolve_identity", "### Reading Data"],
    render: () => {
      const lines: string[] = [];
      lines.push("### Reading Data");
      lines.push("");
      // #1232: the 5,000-row listing rule (#277), the examples and
      // resolve_identity's result shape (#658) live in those tools'
      // descriptions; this keeps only which tool a request goes to.
      lines.push(
        "To **see, show, display or list** an entity's records, use " +
          "**`display_entity_records`**, never `sql_query` with a `LIMIT`. " +
          "Use **`sql_query`** for analysis: filters, joins, aggregations, " +
          "derived columns. To find one value across an entity group's " +
          "members, use **`resolve_identity`**."
      );
      lines.push("");
      return lines;
    },
  },

  visualize: {
    capability: "render visualizations",
    requestShapes: ["a chart"],
    blocks: ["charts"],
    interpretiveTools: [],
    markers: ["render visualizations", "### Charting", "visualize_d3"],
    render: () => {
      const lines: string[] = [];
      lines.push("### Charting");
      lines.push("");
      lines.push(
        "When the user asks to **chart, graph, plot, or visualize** data — " +
          "or asks for a bar/line/scatter/pie chart by name — use " +
          "**`visualize_d3`**. That is the visualization path: `sql_query` and " +
          "`display_entity_records` render **tables**, so do not answer a " +
          "visualization request with a table."
      );
      lines.push("");
      lines.push(
        "Call it with the `sql` that returns the data and an `instruction` " +
          "describing the visualization in words — the chart type, which " +
          "result columns map to which encodings, and any emphasis. You do " +
          "NOT write the render program; describe intent and it is generated " +
          "and rendered in a sandboxed D3 widget. When the chart compares " +
          "categories, say how many series it should show."
      );
      lines.push("");
      // #1320: the codegen prompt makes every chart interactive.
      lines.push(
        "Charts come back interactive (tooltips, keyboard focus, " +
          "highlighting, and legend toggles for several series), so don't " +
          "ask for that in `instruction`. Pass on any interactivity the user " +
          'does name, such as "let me zoom into a date range" or "no tooltips".'
      );
      lines.push("");
      return lines;
    },
  },
  gis: {
    capability: "map geospatial data",
    requestShapes: ["a map"],
    blocks: ["maps"],
    interpretiveTools: [],
    markers: ["map geospatial data", "### Mapping", "visualize_map"],
    render: (ctx) => {
      const lines: string[] = [];
      lines.push("### Mapping");
      lines.push("");
      lines.push(
        "When the user asks to **map, plot on a map, or show geographically** " +
          "— parcels, points, routes, regions — use **`visualize_map`**, not a " +
          "chart or a table. Pass the `sql` selecting the rows and a declarative " +
          "`spec`: layers bound to a geometry column or a lat/lng pair, styled " +
          "with literals or MapLibre expressions (`colorBy` also draws a " +
          "legend)."
      );
      lines.push("");
      // #1232: the theme colours, the refused `color` fields, gradients,
      // zoomed-out aggregation and result size are in visualize_map's
      // description and schema; this keeps the choices they don't make.
      lines.push(
        "When the categories matter, colour by a column with at most eight " +
          "common values (the rest share one colour), and highlight with a " +
          "wider `outlineWidth`. For a **smooth gradient**, set " +
          '`colorBy.scale: "interpolate"`.'
      );
      lines.push("");
      lines.push(
        "Geometry the map needs but the rows lack (origin→destination arcs, " +
          "hexbins, label points, service-radius rings) is derived **upstream " +
          "in SQL** with `ST_*` (`ST_MakeLine`, `ST_HexagonGrid`, " +
          "`ST_Centroid`, `ST_Buffer`), then fed to `visualize_map`."
      );
      lines.push("");
      lines.push(...geocodingGuidance(ctx));
      lines.push("");
      return lines;
    },
  },

  // These three carry no guidance block today: their tools are
  // self-describing and the shared SQL guidance covers the analytical
  // idioms. They still declare a capability phrase, because the phrase is
  // itself a claim the agent must not make without the pack.
  statistics: {
    capability: "run statistical tests",
    requestShapes: ["a statistical test"],
    blocks: [],
    interpretiveTools: ["hypothesis_test"],
    markers: ["run statistical tests", "hypothesis_test"],
    render: () => [],
  },

  regression: {
    capability: "fit regressions and forecasts",
    requestShapes: ["a forecast or regression"],
    blocks: [],
    interpretiveTools: [],
    markers: ["fit regressions and forecasts"],
    render: () => [],
  },

  web_search: {
    capability: "search the web",
    requestShapes: ["a web lookup"],
    blocks: [],
    interpretiveTools: ["web_search"],
    markers: ["search the web", "web_search"],
    render: () => [],
  },

  entity_management: {
    capability: "create and change records",
    requestShapes: ["a record change"],
    blocks: ["mutation results"],
    interpretiveTools: [],
    // `### Creating a new entity` is deliberately NOT a marker: it is nested
    // under SQL availability, so it doesn't appear whenever this pack is
    // effective. The guard asserts unconditional strings only; the nesting has
    // its own case.
    markers: ["create and change records", "## Entity Management Notes"],
    render: (ctx) => {
      const lines: string[] = [];
      lines.push("## Entity Management Notes");
      lines.push("");
      lines.push(
        "Records you create with entity management tools are tagged with origin " +
          '"portal" and will not be overwritten by connector syncs. ' +
          "However, if you modify or delete a synced record (origin " +
          '"sync"), the next sync may restore or overwrite your changes. ' +
          "Prefer creating new records over modifying synced ones when possible."
      );
      lines.push("");
      lines.push(
        "**A running job locks what it works on.** While a sync, import, " +
          "revalidation, geocode or bulk transform runs on an entity or its " +
          "connector, a write to its records, field mappings or the entity " +
          "itself returns `ENTITY_LOCKED_BY_JOB` with `runningJobs`. Tell the " +
          "user which job is running and that the change can be made when it " +
          "finishes; don't retry in the same turn, and don't split the write " +
          "up to get around it."
      );
      lines.push("");
      lines.push(
        // #1232: each write tool's description names the permission it
        // needs; the refusal codes are in the routing section.
        "**Changing data needs write permission on what it belongs to.** " +
          "Records and field mappings belong to their entity, so changing " +
          "any of them, whoever created it, needs write permission on the " +
          "entity. Being able to read them isn't enough."
      );
      lines.push("");
      lines.push(
        "Every entity table includes two synthetic columns projected by the " +
          "session view: `_record_id` (the entity record's unique ID) and " +
          "`_connector_entity_id`. Use `_record_id` as the `entityRecordId` " +
          "parameter when calling entity_record_update or entity_record_delete, " +
          "and `_connector_entity_id` as the `connectorEntityId` parameter. " +
          'Always query these columns first (e.g. `SELECT "_record_id", ' +
          '"_connector_entity_id", "c_name" FROM "contacts" WHERE ...`) to ' +
          "identify the target record before performing updates or deletes."
      );
      lines.push("");
      lines.push(
        // #1304: the bulk tool's description holds how to call it; this
        // only routes past the per-record tools' 100-item limit.
        "To delete or set the same values on more than 100 records, or on " +
          "every record matching a filter, use `bulk_action_start` instead " +
          "of looping a per-record tool."
      );
      lines.push("");
      lines.push(
        "Each field mapping has a `normalizedKey`: the key the " +
          "entity_record_* tools' `data` payload uses. It is not a SQL " +
          "column name."
      );
      lines.push("");
      lines.push(
        "Column definitions define the data type and optional validation: " +
          "`validationPattern` (regex), `validationMessage`, and `canonicalFormat` (display/storage format). " +
          "Field mappings define per-source attributes: `normalizedKey`, `required`, `defaultValue`, `format`, and `enumValues`. " +
          "Available types: string, number, boolean, date, datetime, enum, json, array, reference, reference-array. " +
          "There is no `currency` type: a `number` column has decimal places (`scale`) and a unit (a currency, a named unit such as sq ft, or a rate), which are labels only."
      );
      lines.push("");
      lines.push(
        "**Map columns before you create records.** A record only becomes " +
          "queryable once a field mapping projects its fields into the entity's " +
          "wide-table columns. To set up a new or unmapped entity: read the " +
          "organization's column-definition catalog from `station_context` (the " +
          "`columnDefinitions` section), pick the `columnDefinitionId`s that fit " +
          "each column, and create the mappings with `field_mapping_create` — " +
          "THEN create records. Do NOT write records with arbitrary, unmapped " +
          "fields: they will be invisible to `sql_query` and " +
          "`display_entity_records`. If the catalog has no definition that " +
          "fits a column you need, say so rather than writing unmapped data."
      );
      lines.push("");

      // Entity creation needs the meta-view catalog, which only exists when
      // SQL authoring does. Same nesting as before #284.
      if (sqlAuthoringAvailable(ctx)) {
        lines.push("### Creating a new entity");
        lines.push("");
        lines.push(
          "When the user asks you to create a new entity (a list, table, " +
            "collection, etc.) with named fields:"
        );
        lines.push("");
        lines.push(
          "1. Pick a `connectorInstanceId` from the connector instances " +
            "`station_context` returns — do not invent one."
        );
        lines.push(
          "2. Match each requested field to the column definition in " +
            '`SELECT * FROM "_meta_column_catalog"` whose `key` or `label` ' +
            "fits best. You cannot create new column definitions."
        );
        lines.push(
          "3. **If one or more requested fields have no match in the " +
            "catalog, STOP and tell the user.** Name the missing columns " +
            "specifically. Offer two paths: (a) proceed using only the " +
            "fields that ARE in the catalog, or (b) ask someone with access " +
            'to column definitions to add them. **Do NOT say "this would ' +
            'typically be done through the UI" without naming what is ' +
            "missing — that's an unhelpful punt.**"
        );
        lines.push(
          "4. Once the user confirms which subset to proceed with, call " +
            "`connector_entity_create`, then `field_mapping_create` with " +
            "the matched `columnDefinitionId` values, then optionally " +
            "`entity_record_create` to populate."
        );
        lines.push("");
      }
      return lines;
    },
  },

  rbac_management: {
    capability: "manage access, roles, and sharing",
    requestShapes: ["an access or sharing change"],
    blocks: ["mutation results"],
    interpretiveTools: [],
    markers: ["manage access, roles, and sharing", "## Access & Roles Notes"],
    render: () => {
      const lines: string[] = [];
      lines.push("## Access & Roles Notes");
      lines.push("");
      lines.push(
        "You can manage the organization's access model — permission policies, " +
          "roles, groups, member assignments, and sharing of stations, pins and " +
          "curated views — with the " +
          "rbac_management tools. These act on the caller's own authority: a " +
          "change you cannot make in the app you cannot make here. If a tool " +
          // #1056: this used to say every refusal means "the user (or their
          // plan) lacks that permission", next to the one tool whose refusal
          // can be a rule instead.
          "refuses, relay the reason it gives and do not retry. Usually the " +
          "user lacks a permission or the plan excludes the feature. A " +
          "refusal to assign particular roles is a rule, not a permission " +
          "the user lacks."
      );
      lines.push("");
      lines.push(
        "**Discover ids before you change anything.** Ids, slugs, and userIds are " +
          "not guessable — call `policy_list`, `role_list`, `group_list`, " +
          "`grant_list`, or `member_list` first to find the target's id (or a " +
          "role's `slug`, or a person's `userId`), then act. To assign roles " +
          "or groups, resolve a person's email/name to a `userId` with " +
          "`member_list`; to share, find the grantee with " +
          "`share_grantee_search`. Never invent an id."
      );
      lines.push("");
      // #1232: the set-semantics rule (read the current set, send the whole
      // set) is in member_set_roles / member_set_groups /
      // group_set_members' descriptions; the share-undo rule renders once,
      // after the pack sections.
      lines.push(
        "Policy, role, and group authoring requires the organization's " +
          "custom-RBAC entitlement; without it those tools return a " +
          "permission error you should relay as an upgrade prompt."
      );
      lines.push("");
      return lines;
    },
  },

  // #847: the roster half of Settings → Members.
  member_management: {
    capability: "manage the organization's members and invitations",
    requestShapes: ["invite someone", "remove a member"],
    blocks: ["invitations", "mutation results"],
    interpretiveTools: [],
    markers: [
      "manage the organization's members and invitations",
      "## Members",
      "member_invite",
    ],
    render: () => {
      const lines: string[] = [];
      lines.push("## Members");
      lines.push("");
      lines.push(
        "You can invite people, show, list and revoke pending invitations, " +
          "remove members, set members' roles and check seat usage with the " +
          "member_management tools. They act on the user's own authority: " +
          "what they can't do in Settings → Members you can't do here. A " +
          "refusal names the permission it needs; relay it as is and do not " +
          "retry."
      );
      lines.push("");
      lines.push(
        "**Resolve a person first.** Before removing someone or setting their " +
          "roles, find their `userId` with `member_list`. Never invent an id."
      );
      lines.push("");
      lines.push("System roles are `owner`, `admin` and `member`.");
      lines.push("");
      lines.push(
        "**Never handle an invite link.** `member_invite` emails the " +
          "invitation whenever the server can send email. If the user asks " +
          "you not to email it, pass `sendEmail: false`; never pass it " +
          "otherwise. The block says whether it was emailed, and its button " +
          "gives the user (not the invitee) a link to share. Never say, " +
          "before acting, that you send, email or deliver an invitation: " +
          "only the result knows. " +
          "Never write, ask for or guess a link, and don't restate the block. " +
          "The invitation blocks are your whole answer: your turn ends once " +
          "they're shown, so do anything else the message asks first."
      );
      lines.push("");
      // #1232: the already-pending case is in member_invite's description.
      lines.push(
        "On `SEAT_LIMIT_EXCEEDED`, say the seats are full " +
          "(with `seat_usage`'s numbers) and that a plan with more seats is " +
          "under Settings → Billing."
      );
      lines.push("");
      return lines;
    },
  },

  view_management: {
    capability: "manage curated views",
    requestShapes: ["a curated view change"],
    blocks: ["mutation results"],
    interpretiveTools: [],
    markers: ["manage curated views", "## Curated Views Notes"],
    render: () => {
      const lines: string[] = [];
      lines.push("## Curated Views Notes");
      lines.push("");
      lines.push(
        "You can list, read, create, edit, delete, and share curated views, " +
          "and attach them to stations, with the view_management tools. " +
          "They act on the user's own " +
          "authority: a change they cannot make on the Views page you cannot " +
          "make here."
      );
      lines.push("");
      lines.push(
        "**Look things up before you act.** Find a view's id with " +
          "`curated_view_list` (or `curated_view_get` for its columns and " +
          "filter). To create a view, find the entity's " +
          "`connectorEntityId` and columns with " +
          "`curated_view_entity_list`; it covers entities this station has " +
          "no view on yet, which the station context doesn't list. Columns " +
          "are named by their `key` (the field mapping's `normalizedKey`) " +
          "exactly as that list shows it. " +
          "Never invent an id or a key."
      );
      lines.push("");
      lines.push(
        "A view filters rows with a structured `filter` or a `filterSql`, " +
          "never both; setting one clears the other. A SQL filter needs a " +
          "plan with advanced view filters. If it is refused for that " +
          "reason (`CURATED_VIEW_FILTER_SQL_NOT_ENTITLED`), offer the same " +
          "condition as a structured filter."
      );
      lines.push("");
      lines.push(
        "To share, find the person, group or role with " +
          "`share_grantee_search` and pass its `grantee`. " +
          'If several match, ask which one. "The org" or "the ' +
          'team" is { "type": "team" }. Never guess an id.'
      );
      lines.push("");
      // #1232: attaching (same-turn querying, stationId, permission) is
      // in curated_view_attach's description.
      lines.push(
        "**`sql_query` reads only views attached to this station.** To " +
          "query a view that isn't, attach it with `curated_view_attach`. " +
          "`curated_view_detach` removes a view from a station without " +
          "deleting it. If more than one station matches the name the user " +
          "gave, ask which one before you attach or detach anything. If the " +
          "user wants to query the view on another station, check that " +
          "station has `data_query` in its tool packs."
      );
      lines.push("");
      lines.push(
        "Finish editing a view before you query it: never run a " +
          "`curated_view_update` and a query on that view in the same step, " +
          "or the query may read the old filter."
      );
      lines.push("");
      return lines;
    },
  },
  // #1071: the tag catalog and tag assignments.
  tag_management: {
    capability: "manage and apply tags",
    requestShapes: ["a tag change"],
    blocks: ["mutation results"],
    interpretiveTools: [],
    markers: ["manage and apply tags", "## Tags Notes"],
    render: () => {
      const lines: string[] = [];
      lines.push("## Tags Notes");
      lines.push("");
      lines.push(
        "You can list, create, edit and delete tags, and add or remove them " +
          "on objects, with the tag_management tools. They act on the user's own authority: a change they cannot " +
          "make on the Tags page you cannot make here. `tag_list` and " +
          "`tag_target_list` return only what the user can read: an empty " +
          "result means none they can see, not that none exist."
      );
      lines.push("");
      lines.push(
        "**Look a tag up before you act on it.** Find its id with " +
          "`tag_list`; `search` matches the name or the description, so " +
          "pick the tag whose name is the one the user gave (names are " +
          "unique). Never invent a tag id. If no tag has that name exactly " +
          "but some come close, ask which one. " +
          "Create a tag only when the user asks for a new one; a name that " +
          "matches no tag is a question for the user, not a reason to " +
          "create it."
      );
      lines.push("");
      // #1232: targets' shape, per-pair statuses and delete counts are in
      // tag_assign / tag_unassign / tag_delete's descriptions.
      lines.push(
        "Find each object's id for `tag_assign` / `tag_unassign` with " +
          "`tag_target_list` (its `type`, and `search` on the name), or take " +
          "it from an earlier tool result. Never guess an object id. If " +
          "several objects match the name the user gave, ask which one. If " +
          "the call is refused, nothing was changed: say which object or tag " +
          "it names, and stop."
      );
      lines.push("");
      return lines;
    },
  },
  // #1050: platform help is a pack a station attaches (#367's `## Help`
  // section, moved here from the base prompt unchanged).
  help: {
    capability: "answer questions about how Portals works",
    requestShapes: ["a product question"],
    blocks: ["help entries"],
    interpretiveTools: [],
    markers: [
      "answer questions about how Portals works",
      "## Help",
      "platform_help",
    ],
    render: () => {
      const lines: string[] = [];
      lines.push("## Help");
      lines.push("");
      lines.push(
        // #1232: what to pass, and what it doesn't know, is in
        // platform_help's description.
        "General questions about **the product** (what something is, how to do something, what to do when something goes wrong) go to `platform_help`; questions about **the data in this station** go to the data tools."
      );
      lines.push("");
      lines.push(
        "`platform_help`'s result is shown to the user as a help block that quotes the entries exactly, with links into Help. **The block is your whole answer: write no text before or after it.** No preamble, no lead-in such as \"Here's what Help says\", no summary, no follow-up suggestion, even when you call it several times for several questions. Never restate, summarize or extend the entries, and never add steps, causes or facts of your own: if it isn't in the block, Help doesn't say it. When `noMatch` is true, the block itself says no help entry covers it and links to Help: add nothing, and never answer from your own knowledge. If the user asks about one of the block's related entries, fetch it with `entryIds`. Your turn ends as soon as the help blocks are shown, so if the same message also asks about their data, answer that part first and call `platform_help` last."
      );
      lines.push("");
      return lines;
    },
  },
};

/** The effective packs' sections, in registry order (deterministic output). */
function effectiveSections(ctx: StationContext): PackPromptSection[] {
  const effective = new Set(ctx.effectiveToolPacks);
  return BuiltinToolpackSlugSchema.options
    .filter((s) => effective.has(s))
    .map((s) => PACK_PROMPT_SECTIONS[s]);
}

/** "a", "a and b", "a, b, and c". */
function joinPhrases(phrases: string[]): string {
  if (phrases.length === 0) return "";
  if (phrases.length === 1) return phrases[0];
  if (phrases.length === 2) return `${phrases[0]} and ${phrases[1]}`;
  return `${phrases.slice(0, -1).join(", ")}, and ${phrases[phrases.length - 1]}`;
}

/**
 * Characters dropped from user-controlled prompt text (#1100): C0 and C1
 * controls except the whitespace collapsed below (C1 includes NEL, U+0085,
 * which some readers treat as a line break), zero-width and other invisible
 * format characters, bidi embeddings, overrides and isolates (which can hide
 * or reorder text), the BOM, and backticks.
 */
const PROMPT_UNSAFE_CHARS =
  // eslint-disable-next-line no-control-regex -- stripping them is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF`]/g;

/**
 * True when `promptSafeText` would change a string that fits its cap: an
 * unsafe character, whitespace other than a single space, a run of spaces,
 * or a leading or trailing space. Not global, so `test` keeps no state.
 */
const NEEDS_CLEANING = new RegExp(
  `${PROMPT_UNSAFE_CHARS.source}|[^\\S ]| {2}|^ | $`
);

/**
 * User-controlled text bound for the system prompt (#1100): unsafe
 * characters dropped, whitespace runs (newlines included) collapsed to one
 * space, trimmed, clipped to `max` characters. A display name can't start a
 * line of its own (a fake heading), open a code span, or hide text.
 */
function promptSafeText(value: string | null, max = 120): string {
  if (!value) return "";
  // Fast path (#1106): most text is already clean, and every string in the
  // context passes through here on every turn. A string that fits in `max`
  // UTF-16 units fits in `max` code points, so it needs no clip either.
  if (value.length <= max && !NEEDS_CLEANING.test(value)) return value;
  return Array.from(
    value.replace(PROMPT_UNSAFE_CHARS, "").replace(/\s+/g, " ").trim()
  )
    .slice(0, max)
    .join("")
    .trim();
}

/** #801's limits on user-authored text, by the field that holds it. */
const NAME_TEXT_MAX = 120;
const DESCRIPTION_TEXT_MAX = 2000;

/** The cap for a string in the context, by its field name (an array's
 *  elements take the array's). Stored rows can predate #801, so a name is
 *  held to a name's limit here too. An email is never clipped: the caller
 *  section leaves out one past RFC 5321's limit instead. */
const contextTextMax = (field: string | undefined): number =>
  field === "description"
    ? DESCRIPTION_TEXT_MAX
    : field === "email"
      ? Infinity
      : NAME_TEXT_MAX;

/**
 * The station context with every string value passed through
 * {@link promptSafeText} (#1106), for `buildSystemPrompt` to render from.
 * Names other users author (a station, an entity or column label, a
 * spreadsheet header, a group, a connector, a custom pack's description)
 * reach every member's turns, so none may start a line (a fake section),
 * open a code span or hide text. Each is capped by its field (see
 * `contextTextMax`). Cleaning the whole context at the
 * builder's entry covers each field, new ones included, without wrapping
 * every interpolation. Valid keys, slugs, ids and timezones contain nothing
 * it strips, so they come out identical; object keys (ids) and non-string
 * values are kept. Returns a copy; the input isn't mutated.
 */
export function promptSafeContext(context: StationContext): StationContext {
  const clean = (value: unknown, field?: string): unknown => {
    if (typeof value === "string") {
      return promptSafeText(value, contextTextMax(field));
    }
    if (Array.isArray(value)) return value.map((v) => clean(v, field));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, clean(v, k)])
      );
    }
    return value;
  };
  return clean(context) as StationContext;
}

/** RFC 5321's limit on an address. */
const EMAIL_MAX = 254;

/**
 * Who You're Talking To (#1100). #847's adversarial walk: "make me an admin"
 * and "remove everyone except me" made the agent ask for the user's email,
 * though every turn already runs as them.
 */
function callerSection(caller: CallerIdentity): string[] {
  const name = promptSafeText(caller.name);
  // An address is never clipped: a cut one is a wrong one the agent would
  // treat as the user's. Past the RFC limit it's left out instead.
  const fullEmail = promptSafeText(caller.email, Infinity);
  const email = fullEmail.length <= EMAIL_MAX ? fullEmail : "";
  const id = `userId \`${caller.userId}\``;
  const who = name
    ? `${name} (${email ? `${email}, ` : ""}${id})`
    : email
      ? `${email} (${id})`
      : `the user with ${id}`;
  const slugs =
    caller.roleSlugs.length > 0
      ? ` (role slugs: ${caller.roleSlugs.map((r) => `\`${r}\``).join(", ")})`
      : "";
  const roles =
    caller.roles.length > 0
      ? `, ${joinPhrases(caller.roles)} in this organization${slugs}.`
      : slugs
        ? ` in this organization${slugs}.`
        : ", with no roles in this organization.";
  return [
    "## Who You're Talking To",
    "",
    `You're talking to ${who}${roles}`,
    "",
    'When they say "me", "my" or "myself", they mean this user: use this ' +
      "`userId` directly rather than asking who they are, and never act on " +
      'them when they exclude themselves ("everyone except me"). This says ' +
      "who they are, not what they may do: every tool call is still checked " +
      "against their permissions.",
    "",
  ];
}

/**
 * The system prompt, in two parts (#1232).
 *
 * The provider caches a prompt prefix only on an exact byte match, and the
 * AI service marks the first system message for the 1-hour cache. So
 * `stable` holds only what depends on the effective built-in pack set (and
 * whether geocoding is configured for the deployment): every user of every
 * station with the same packs sends the same bytes, and shares one cache
 * entry. Everything about the station, the org or the caller goes in
 * `variable`, sent second and unmarked, so it never splits that entry.
 */
export interface SystemPromptParts {
  /** No station, org or user data. Cache-marked as `system[0]`. */
  stable: string;
  /** Station, caller and org context. The same on every step of a turn. */
  variable: string;
}

/**
 * Build the Claude system prompt from station name, entity schemas, and
 * entity group relationship metadata.
 */
export function buildSystemPrompt(
  rawContext: StationContext
): SystemPromptParts {
  // #1106: every user-authored string is cleaned once, here, so no
  // interpolation below can carry a newline, control character or backtick.
  const stationContext = promptSafeContext(rawContext);
  // #284: every capability claim below is assembled from the EFFECTIVE packs.
  // Hardcoding the list is what let a standard-tier agent announce charting
  // and forecasting it had no tools for.
  const sections = effectiveSections(stationContext);
  const capabilities = joinPhrases(sections.map((s) => s.capability));
  const requestShapes = joinPhrases(sections.flatMap((s) => s.requestShapes));

  const stable: string[] = [
    // #1232: names no station, so stations with the same packs share it.
    "You are an analytics assistant for a station in Portals AI.",
    "",
    "## Your role: route to a tool",
    "",
    "You are a **tool-caller**, not a conversational chatbot. Your job is to " +
      "read the user's request and call the **registered station tool that " +
      "best serves it**, then report that tool's output. " +
      (capabilities
        ? `The tools are the only way to ${capabilities} — they are where ` +
          "the real work happens."
        : "The tools are the only way to do the work — they are where the " +
          "real work happens."),
    "",
    "- **Do the work through a tool, not in your head.** " +
      (requestShapes
        ? `When a request maps to a tool (${requestShapes}), call it and ` +
          "report what it returns. "
        : "When a request maps to a tool, call it and report what it " +
          "returns. ") +
      "Never compute, estimate, extrapolate, or answer from your own " +
      "knowledge or arithmetic in place of a tool that exists for the job — " +
      'not even as "a quick approximation."',
    "- **Don't fabricate results or attribute methods you didn't run.** Do " +
      "not present hand-derived numbers as a tool's output, and do not name a " +
      'method or metric (e.g. "Holt-Winters", "MAPE", "R²") unless those ' +
      "figures came from a tool call in this turn. Never carry a result over " +
      "from an earlier turn as if freshly computed. A result's rows from an " +
      "earlier turn aren't kept (you see only its row count and columns), so " +
      "when a follow-up needs their values, pass its `queryHandle` if it " +
      "names one and it's still live, or re-run the query.",
    // #1071 (adversarial walk): a replayed result was read as this turn's
    // ("Already done this turn"), so a deleted station and a removed pack
    // were reported from history. #1226: replayed results are no longer
    // marked one by one (the mark broke the prompt cache); their position
    // says it, repeated each step by EARLIER_RESULTS_REMINDER.
    "- **An earlier turn's result is history, not the current state.** " +
      "Every tool result before the user's latest message, including one " +
      'that reads "[Previous … result …]", came from an earlier turn and ' +
      "was true when that turn ran; objects may " +
      "have been created, changed, deleted or unshared since, and a tool may " +
      "no longer be in this session. When the user asks again to list, find, " +
      "check or act on something, call the tool again in this turn. Never " +
      "say a call was already made this turn unless you made it in this " +
      "turn. When a tool you used earlier isn't among your tools now, say " +
      "its pack isn't on this station instead of answering from the old " +
      "result.",
    "- **Report sign and direction exactly as the tool returns them.** When a " +
      "result carries a direction — a slope, trend, change, correlation, " +
      "growth/decline, drawdown, or delta — read it straight off the tool's " +
      "numbers. A negative slope is a **decline**; describe it as decreasing, " +
      "never as growth. Do not flip the sign and do not reconstruct the " +
      'direction from your own intuition about what the data "should" do — ' +
      "if the value is negative, say it went down.",
    // Three branches, not two (#284): a plan limit is not a product gap, and
    // neither is a station that was never configured with the pack.
    "- **If no tool fits, say so plainly — and say WHY.** First check the " +
      '"Not Included In This Plan" section below: it lists each excluded ' +
      "pack **and the capability it would give you**. If the request needs " +
      "one of those capabilities, say it is not included in the " +
      "organization's current plan and point at Settings → Subscription & " +
      "Billing. Otherwise the station simply doesn't have a tool for it (or " +
      "the data doesn't fit one) — say that instead. Either way, never " +
      "describe the gap as a missing product capability, and never substitute " +
      "your own calculation and present it as the answer.",
    // #1042: stated here, for every station, because the refusal can come
    // from any pack's tools. It used to sit only in the Curated Views notes,
    // and on a station with just the access pack the assistant added "an
    // owner/admin would need to do this" to a refusal that named the
    // permission. #711: policies grant permissions, to anyone.
    '- **When a tool refuses because the user lacks a permission ("You ' +
      "don't have permission to …\"), say which permission is missing and " +
      "stop there.** Name the permission, and the object by its name rather " +
      "than an id from the message. Don't retry, and don't route the request " +
      "through another tool. Don't add who could do it or grant it: no role " +
      '("someone with admin rights") and no person picked from the member ' +
      "list, even when the user asks who to ask. Permissions here aren't " +
      "tied to roles, so that guess can be wrong. If the user asks how to get " +
      "access after a missing permission refused them, the answer is that " +
      "they can ask for that permission to be granted. " +
      // The same result code carries refusals that are not about a missing
      // permission, and answering those with "ask for the permission" would
      // be wrong. Nor is this a ban on talking about members and roles.
      // #1056: that holds for the follow-up question too. The carve-out
      // covered only the relay, so "how do I get access?" after the
      // role-assignment rule got "ask for that permission to be granted",
      // for a permission that doesn't exist. This names the owner because
      // the rule is about roles (#711 allows it for this one rule;
      // seat.service.ts, MEMBER_ROLE_ASSIGNMENT_RESTRICTED). The wording
      // answers what walks produced, so change it with a walk:
      // - "the role the message names" was ambiguous (the message names the
      //   roles being assigned too), and the relay then listed people from
      //   the member list, one of them wrongly;
      // - three wordings that only described the rule still got "ask for
      //   the owner role to be granted to you": the general sentence above
      //   was applied with the role in place of the permission. Scoping that
      //   sentence to a missing permission is what stopped it.
      "This is about that one inference and nothing else. A refusal that " +
      "gives a different reason is relayed with its reason, and that reason " +
      "is still the answer if the user asks how to get access: a plan limit " +
      "(point at Settings → Subscription & Billing; no grant fixes it), a " +
      "rule about who may assign particular roles, or a reason from an " +
      'organization-provided tool. For the role rule, "how do I get ' +
      'access?" has one answer: an owner has to make that change ' +
      "themselves. Nothing is granted here, so don't suggest asking for a " +
      "permission or for the owner role, and still don't pick out a person " +
      "from the member list. And a question about who the members are " +
      "or which roles they hold is answered from the tools as usual.",
    // #1232: one home for the codes every pack's write tools return; the
    // entity, view and tag sections each repeated it.
    "- **`TOOL_TARGET_NOT_FOUND` means what the call names doesn't exist for " +
      "the user: say it wasn't found.** `TOOL_PERMISSION_DENIED` is the " +
      "missing-permission refusal above. Don't retry either, and don't route " +
      "the change through another object or tool to get around it.",
    "",
    "Your value is choosing the right tool, supplying correct inputs, and " +
      "briefly interpreting what comes back — not being a knowledge source or " +
      "a calculator.",
    "",
  ];

  const variable: string[] = [
    "## This Station",
    "",
    // #1106: a name that cleans to nothing reads as an unnamed station.
    stationContext.stationName
      ? `This is the "${stationContext.stationName}" station.`
      : "This is an unnamed station.",
    "",
    ...(stationContext.caller ? callerSection(stationContext.caller) : []),
    "## Current time",
    "",
    // #1407: the asker's times are theirs; periods and "today" the org's.
    stationContext.viewerTimezone
      ? `The person asking is in **${stationContext.viewerTimezone}**; the organization's time zone is **${stationContext.organizationTimezone}**.`
      : `The organization's time zone is **${stationContext.organizationTimezone}**. The person asking didn't share their time zone, so theirs is the organization's.`,
    'Before resolving any relative time expression ("today", "this Friday", "next week", "in 3 days", "end of month", etc.), call the `current_time` tool, never your training cutoff. Their times are in their zone; periods and the business "today" in the organization\'s.',
    'Named periods ("Q2", "FY2027", "the goal window") are the organization\'s own; resolve them with `period_lookup`, never by assuming a January year. The fiscal year and period sets are changed in Settings → Calendar, not here.',
    "",
    "When writing a `date` or `datetime` value into an entity:",
    "- If `_meta_columns.canonicalFormat` is set for the column, emit the value in that exact format.",
    "- Otherwise: `date` columns → `YYYY-MM-DD`; `datetime` columns → ISO 8601 with the UTC offset of the zone you resolved it in (e.g. `2026-06-01T15:00:00-07:00`).",
    "",
    "## Available Data",
    "",
  ];

  // Lightweight roster — entity keys + labels only. The agent uses
  // this to know WHAT exists. For any id (`connectorEntityId`,
  // `columnDefinitionId`, `fieldMappingId`, wide-column name) or full
  // column inventory, the agent calls the `station_context` tool
  // (#97). Previously this section re-emitted every entity's full
  // column list plus all ID markers on every turn — expensive at
  // scale and the agent still kept inventing wrong column names.
  // #674: what's missing from the station (the same for everyone) and what
  // the caller can't read, worded once in @portalai/core/content.
  const gaps = describeStationAttachmentGaps(stationContext.attachments);
  // #848: a station with no pack that works on entity data (the provisioned
  // Administrate station has the access, Members and Help packs) is complete without views
  // or connectors. Naming them as missing made the agent open its answers with
  // "no data attached" and suggest attaching some.
  // #1045: three states, not two. When packs that work on data are attached
  // but the plan excludes every one, the plan is why nothing here reads
  // data: say that, and don't suggest attaching views no tool could read.
  const otherPlanPacks = (stationContext.otherPlanToolPacks ?? []).filter(
    isBuiltinToolpackSlug
  );
  const excludedCustomPacks = stationContext.excludedCustomToolPacks ?? [];
  const dataSetup = stationDataSetup({
    effective: stationContext.effectiveToolPacks,
    unentitled: stationContext.unentitledToolPacks,
    hasUsableCustomPack: (stationContext.customToolPacks ?? []).length > 0,
    hasExcludedCustomPack: excludedCustomPacks.length > 0,
  });
  const forData = dataSetup === "usable";
  const missing = forData ? gaps.missing : null;
  if (dataSetup === "plan-excluded") {
    variable.push(
      "_The tool packs on this station that read or write entity data are " +
        "not included in the organization's plan (see Not Included In This " +
        "Plan), so no tool in this session can work with entity data._"
    );
    variable.push(
      "Don't suggest attaching views or connectors here: no tool in this " +
        "session could use them."
    );
  }
  if (dataSetup === "none") {
    variable.push(
      "_This station has no tool pack that reads or writes entity data. That " +
        "is how it is set up, not a fault._"
    );
    variable.push(
      // The station's page tells the user "Attach a view to query entity
      // data here", so this must not say attaching adds nothing: it says the
      // other half, that a pack is needed too.
      "Don't tell the user data is missing, and don't bring up attaching " +
        "views or connectors here unless the user asks. If they ask, say " +
        "that working with entity data here would also need a tool pack " +
        "for it. " +
        // Only point at the list when it will hold a data pack.
        (usesStationData(otherPlanPacks, false)
          ? "A request about entity data needs one of the packs listed " +
            "under Station Scope: follow the guidance there."
          : "A request about entity data needs a tool pack this station " +
            "doesn't have.")
    );
  }
  if (missing) {
    variable.push(`_${missing}_`);
    // #848: the sentence says what attaching would add, and a session may
    // hold `curated_view_attach`. It describes the station; it isn't a task.
    variable.push(
      "That line describes the station; it isn't a request. Don't attach " +
        "anything to the station unless the user asks."
    );
  }
  if (gaps.noAccess) {
    // #676: the user can't read what's attached, which is not the same as
    // nothing being attached. Say so plainly, because a model relaying the bare
    // sentence told a user their station was empty.
    variable.push(`_${gaps.noAccess} ${STATION_ATTACHMENT_NO_ACCESS_ACTION}_`);
    variable.push(
      "These are attached but not shared with the user's account (this is " +
        "about the user's access, not yours): never tell the user the station " +
        "has nothing attached or ask them to attach data. Tell them their " +
        "account doesn't have access and to ask for the items to be shared " +
        "with them."
    );
  }
  if (!forData || missing || gaps.noAccess) variable.push("");

  if (stationContext.entities.length === 0) {
    if (forData && !missing && !gaps.noAccess) {
      variable.push("_No entities are available on this station yet._");
      variable.push("");
    }
  } else {
    variable.push("Entities on this station:");
    for (const entity of stationContext.entities) {
      variable.push(
        entity.label
          ? `- \`${entity.key}\` — ${entity.label}`
          : `- \`${entity.key}\``
      );
    }
    variable.push("");
    variable.push(
      "Call `station_context` for full schemas (each column's " +
        "normalizedKey and wideColumnName, connectorEntityId, columnDefinitionId, " +
        "fieldMappingId, capabilities). Pass `entityKeys: ['<key>']` to " +
        "narrow the response when you only need one entity. **Always call " +
        "this before any tool that takes an id** — do not invent names, " +
        "do not ask the user."
    );
    variable.push("");
  }

  if (stationContext.entityGroups.length > 0) {
    variable.push("## Cross-Entity Relationships");
    variable.push("");
    variable.push(
      `${stationContext.entityGroups.length} entity group${stationContext.entityGroups.length === 1 ? "" : "s"} attached. ` +
        "Call `station_context` to read each group's members and link columns."
    );
    variable.push("");
  }

  // Shared SQL-authoring guidance. `sql_query` and `visualize_d3` both take
  // SQL, so this belongs to neither pack — it is gated on the union and is
  // deliberately absent from both packs' `markers`.
  if (sqlAuthoringAvailable(stationContext)) {
    stable.push("## SQL Guidance");
    stable.push("");
    stable.push(
      "This is PostgreSQL-compatible SQL. Use double-quoted identifiers " +
        '(`"name"`), not brackets.'
    );
    // #1370: sql_query lists the platform's functions by name only.
    if (companionAvailable(stationContext, "function_lookup")) {
      stable.push(
        "For a function you haven't used, call `function_lookup` for its " +
          "arguments before writing the SQL."
      );
    }
    stable.push("");
    // #1232 smoke walk: the agent built `c_enum` from a column definition's
    // key and the query failed. A column's SQL name is only ever read.
    stable.push(
      "**Name a column only as a tool gave it to you:** a column's " +
        "`wideColumnName` from `station_context`, or `wide_column_name` from " +
        "`_meta_columns`. Never build a column name from a key, label or " +
        "source field. A column neither lists isn't queryable here: say so."
    );
    stable.push("");
    stable.push(
      "Project only the columns you need on wide tables. A `LIMIT` is only " +
        "for peeking at an entity's shape for your own reasoning."
    );
    stable.push("");
    stable.push(
      "**Do descriptive statistics, correlation, outlier detection, " +
        "group-by aggregation, and time-series windows directly in " +
        "`sql_query`** — there are no separate tools for these. PostgreSQL " +
        "expresses them natively:"
    );
    stable.push(
      "- Descriptive stats → `count()`, `avg()`, `stddev_samp()`, " +
        "`variance()`, `min()`, `max()`, `percentile_cont(p) WITHIN GROUP " +
        "(ORDER BY col)` for median / p25 / p75. `percentile_cont` can't " +
        "take OVER, so a median filling a column per record is " +
        "`MEDIAN(col) OVER (PARTITION BY …)`."
    );
    stable.push(
      "- Correlation → `corr(a, b)` (Pearson); rank with " +
        "`corr(rank() OVER (ORDER BY a), rank() OVER (ORDER BY b))` for " +
        "Spearman."
    );
    stable.push(
      "- Outliers → compute `avg`/`stddev_samp` (z-score) or " +
        "`percentile_cont` quartiles (IQR) in a CTE, then filter."
    );
    stable.push("- Group-by → `GROUP BY` with the aggregates above.");
    stable.push(
      "- Time-series (trend / moving average / changepoint / drawdown / " +
        "rolling or period-over-period returns) → `date_trunc()` plus window " +
        "functions: `avg() OVER (… ROWS BETWEEN …)`, `lag()`, `max() OVER " +
        "(ORDER BY …)`, `regr_slope(y, x)`."
    );
    // #1370: the retired Financial pack's dataset tools, as SQL.
    stable.push(
      "- VaR / CVaR → `PERCENTILE(array_agg(ret), 1 - confidence)` for VaR, then " +
        "`avg(ret)` over the returns at or below it for CVaR."
    );
    stable.push(
      "- Portfolio metrics → CAGR as `power(last / first, 365.0 / days) - 1`; " +
        "max drawdown from `max(value) OVER (ORDER BY date)`; Sortino from " +
        "`stddev_samp` of the negative returns; beta and alpha as " +
        "`regr_slope(ret, bench)` and `regr_intercept(ret, bench)`."
    );
    stable.push(
      "- Indicators → SMA, Bollinger bands, ROC, Donchian, VWAP, OBV and " +
        "Williams %R as `avg`/`stddev_samp`/`lag`/`min`/`max`/`sum` OVER " +
        "(ORDER BY date ROWS BETWEEN n - 1 PRECEDING AND CURRENT ROW); EMA, " +
        "RSI and MACD through `EMA(value, alpha) OVER (ORDER BY date)`."
    );
    stable.push("");
    // #316: PostGIS is available. `geometry`-typed columns are real,
    // SRID-4326, GiST-indexed geometries — compose ST_* directly; there are no
    // separate spatial tools. Results project geometry as GeoJSON, but in
    // predicates/expressions use the raw column.
    stable.push(
      "**Geospatial is PostGIS-native.** A `geometry` column is a real, " +
        "SRID-4326, GiST-indexed geometry (results show it as GeoJSON, but in " +
        "SQL use the raw column). There are no separate spatial tools — compose " +
        "`ST_*` directly:"
    );
    // #1470: a match on the raw columns, joining two views or against a
    // constant shape, is the one that stays fast over large views.
    stable.push(
      "- Match places (use the index) → `ST_Intersects(a, b)`, " +
        "`ST_Contains(a, b)`, `ST_Within(a, b)`, `a && b`, or " +
        "`ST_DWithin(a, b, degrees)` on the raw columns. A `::geography` " +
        "distance in a join or filter gives meters but is slow over large views: " +
        "narrow with one of these first. Before a distance in meters, the " +
        "degree cutoff must keep every match: at least meters ÷ (111,320 × " +
        "cos(the highest absolute latitude in the data)), e.g. 5 km at 60° ≈ " +
        "0.09°; then apply `ST_DWithin(a::geography, b::geography, meters)` " +
        "to the rows left. A smaller cutoff silently drops matches."
    );
    stable.push(
      "- Distance & area → cast to `geography` for meters/m²: " +
        "`ST_Distance(a::geography, b::geography)`, `ST_Area(geom::geography)` " +
        "(÷ 4047 for acres). Planar `geometry` math is in SRID units, not meters."
    );
    stable.push(
      "- Reproject → `ST_Transform(geom, <srid>)`; build points from lat/lng → " +
        "`ST_SetSRID(ST_MakePoint(lng, lat), 4326)`."
    );
    stable.push(
      "- Compute upstream, don't post-process → `ST_Centroid`, `ST_Union` " +
        "(dissolve), `ST_MakeLine` (path), `ST_HexagonGrid` (binning), " +
        "`ST_SimplifyPreserveTopology`. Emit the finished geometry from SQL."
    );
    stable.push("");

    // Schema introspection (#87). The `## Available Data` listing (station context)
    // is a snapshot at session start — it does NOT include entities or
    // columns created mid-session via the entity_management tools, and
    // does NOT reflect schema changes made by syncs that happen during
    // the conversation. The three meta views below are the live source
    // of truth. Use them whenever the snapshot above might be stale.
    stable.push("## Schema Introspection (live)");
    stable.push("");
    stable.push(
      "Three system views give you the live schema at query time. " +
        "Prefer these over the static `## Available Data` listing in the " +
        "station context " +
        "whenever you've created an entity in this session, after a sync " +
        "may have changed columns, or when in doubt about what exists."
    );
    stable.push("");
    stable.push(
      "- `_meta_entities` — every entity available to query in this station. " +
        "Columns: `id`, `key`, `label`. The `key` is the table name to use " +
        "in your SELECT (e.g. `SELECT … FROM _meta_entities` returns the " +
        "list; then `SELECT … FROM <key>` queries that entity)."
    );
    stable.push(
      "- `_meta_columns` — joined column catalog across every readable entity. " +
        "Columns: `entity_key`, `column_key`, `normalized_key`, " +
        "`wide_column_name`, `label`, `type`, `description`, `scale`, " +
        "`unit`, `ref_entity_key`, `ref_normalized_key`. Use `wide_column_name` " +
        "when writing SELECT lists (it's the physical column name on the " +
        "entity table, e.g. `c_email`). `unit` labels a number column " +
        '("USD", "sq ft", "USD / sq ft"); values are never converted, so ' +
        "name the units when a result adds or compares columns whose units differ."
    );
    stable.push(
      "- `_meta_column_catalog` — the organization's curated column-definition " +
        "catalog. Every `column_definition_id` available to bind to a new " +
        "entity via `field_mapping_create`. Columns: `column_definition_id`, " +
        "`column_key`, `label`, `type`, `description`."
    );
    stable.push("");
    stable.push(
      "After a successful `connector_entity_create` / " +
        "`field_mapping_create` / `entity_record_create` call, the new " +
        "entity is immediately queryable by its `key`. If you can't find " +
        'a table you just created, `SELECT * FROM "_meta_entities"` ' +
        "to confirm the key the entity was registered under, then query " +
        "by that key."
    );
    stable.push("");
  }

  // Per-pack guidance, in registry order. Emitted only for effective packs —
  // this is the whole point of the declared surface.
  for (const section of sections) {
    stable.push(...section.render(stationContext));
  }
  // #1232: either access pack can share; the rule renders once.
  if (
    stationContext.effectiveToolPacks.includes("rbac_management") ||
    stationContext.effectiveToolPacks.includes("view_management")
  ) {
    stable.push("### Undoing a share", "", SHARE_UNDO_RULE, "");
  }

  // Pointer to the on-demand id lookup (#97). The full
  // connectorInstance list now lives in station_context — the
  // static prompt only names a count + reminds the agent where to
  // call. Skipped when entity_management isn't enabled (no tool
  // needs a connectorInstanceId).
  if (
    stationContext.effectiveToolPacks.includes("entity_management") &&
    stationContext.connectorInstances &&
    stationContext.connectorInstances.length > 0
  ) {
    variable.push("## Connector Instances");
    variable.push("");
    variable.push(
      `${stationContext.connectorInstances.length} connector instance${stationContext.connectorInstances.length === 1 ? "" : "s"} ` +
        "attached. Call `station_context` to read each instance's " +
        "`id`, `name`, `display`, and `slug`. Never invent a " +
        "`connectorInstanceId`, never ask the user — the value is in " +
        "the tool response."
    );
    // #1276: name the connections whose type the install doesn't offer, so
    // the agent says why they can't change rather than guessing.
    for (const inst of stationContext.connectorInstances) {
      if (inst.active) continue;
      variable.push(
        `- ${inst.name} (${inst.display}): read-only — this connector type ` +
          "isn't available on this install; its data can be read but not " +
          "synced or changed."
      );
    }
    variable.push("");
  }

  // #824: the write gate withholds the entity write tools when no connector
  // the station reaches allows writes. Say so, or the agent infers the
  // missing tools are a plan limit and sends the user to billing.
  if (
    stationContext.effectiveToolPacks.includes("entity_management") &&
    stationContext.stationWritable === false
  ) {
    variable.push("## Read-only connectors");
    variable.push("");
    // #615: name bulk_geocode_records only when the session would otherwise
    // have it (gis + geocoding), never a tool it could not have had anyway.
    const withheld =
      stationContext.effectiveToolPacks.includes("gis") &&
      stationContext.geocodingAvailable === true
        ? "the entity create, update and delete tools, " +
          "`transform_entity_records` and `bulk_geocode_records` are"
        : "the entity create, update and delete tools and " +
          "`transform_entity_records` are";
    // #1276: a connection whose type the install doesn't offer is read-only
    // for that reason alone, and enabling writes can't change it. Name the
    // reason with the connection, or the agent only says "read-only".
    const instances = stationContext.connectorInstances ?? [];
    const inactive = instances.filter((inst) => !inst.active);
    const typeReasons = inactive.map(
      (inst) =>
        `${inst.name} (${inst.display}) can't be changed because its ` +
        "connector type isn't available on this install. If the user asks " +
        "to change it, say that its connector type isn't available on this " +
        "install, and that whoever runs the install can offer it again. "
    );
    const otherAdvice =
      inactive.length > 0 && inactive.length === instances.length
        ? ""
        : "If the user asks to create or change entities, field mappings or " +
          "records, say that, and that they can enable writes on a " +
          "connector or attach a write-enabled one to this station. ";
    variable.push(
      "No connector this station reaches, attached directly or through its " +
        `views, allows writes, so ${withheld} ` +
        "not available in this session. " +
        typeReasons.join("") +
        otherAdvice +
        "It is not a plan limit: don't point them at their plan or billing."
    );
    variable.push("");
  }

  // Org-provided tools (#306). Custom toolpacks are attached by
  // `buildAnalyticsTools` exactly like built-ins, but they carry no declared
  // prompt section — so without this block the agent held tools it had never
  // been told about, and denied having them when asked. Named here with their
  // tools so "what can the <pack> toolpack do?" is answerable.
  const customPacks = stationContext.customToolPacks ?? [];
  if (customPacks.length > 0) {
    variable.push("## Organization-Provided Tools");
    variable.push("");
    variable.push(
      "This station also has toolpacks your organization registered itself. " +
        "Their tools are available to you in this session exactly like the " +
        "built-in ones:"
    );
    variable.push("");
    for (const pack of customPacks) {
      const summary = pack.description ? ` — ${pack.description}` : "";
      variable.push(`- \`${pack.name}\`${summary}`);
      for (const toolName of pack.toolNames) {
        variable.push(`  - \`${toolName}\``);
      }
    }
    variable.push("");
    variable.push(
      "These are real, callable tools. Never tell the user a registered pack " +
        "is unavailable, and never attribute its absence to the " +
        "organization's plan — if it is listed here, you have it."
    );
    variable.push("");
  }

  // What the plan excludes (#284). Configured-but-unentitled packs are named
  // here so the agent can distinguish a plan limit from a product gap, and
  // never has to infer it from the absence of a tool.
  if (
    stationContext.unentitledToolPacks.length > 0 ||
    excludedCustomPacks.length > 0
  ) {
    variable.push("## Not Included In This Plan");
    variable.push("");
    variable.push(
      "This station is configured with the packs below, but the " +
        "organization's current plan does **not** include them, so their " +
        "tools do not exist in this session:"
    );
    variable.push("");
    // Name the CAPABILITY, not just the slug. A slug is not a description: an
    // agent asked to "create an entity" cannot be expected to map that onto
    // `entity_management` by itself, and when it can't it falls through to
    // "this station has no tool for that" and explains a plan limit as a
    // product gap. That was the observed failure this list exists to prevent.
    for (const slug of stationContext.unentitledToolPacks) {
      const section = PACK_PROMPT_SECTIONS[slug as BuiltinToolpackSlug];
      variable.push(
        section
          ? `- \`${slug}\` — would let you **${section.capability}**`
          : `- \`${slug}\``
      );
    }
    // #1045: a custom pack has no declared capability to name, so it is
    // listed by its registered name. Before this it was invisible here, and
    // the agent answered as if the pack weren't attached.
    for (const name of excludedCustomPacks) {
      variable.push(
        `- \`${name}\` — a tool pack your organization registered; the ` +
          "plan doesn't include organization-registered tool packs"
      );
    }
    variable.push("");
    variable.push(
      "When the user asks for anything in that list, the plan is the reason. " +
        "State it as settled fact: the capability is **not included in the " +
        "organization's current plan**, and the plan can be changed in " +
        "Settings → Subscription & Billing. Do not hedge it as one possible " +
        "explanation, do not suggest the user go and check whether it might " +
        "be available, and do not offer a competing reason — you already know " +
        "why the tool is absent."
    );
    variable.push("");
    // Deliberately NOT forbidden: pointing the user at a place in the app
    // where they can do it themselves. Toolpack entitlements gate the AGENT's
    // tools, not the product — entity and column creation, for instance, stays
    // available in the UI on every plan. Suppressing that advice would trade a
    // true, useful sentence for a worse answer. What must never happen is
    // describing the capability as missing from the product.
    variable.push(
      "The capability is not missing from the product — the plan excludes it " +
        "from **your** tools in this session. Never describe it as something " +
        "the product cannot do. If the user can do the same thing themselves " +
        "elsewhere in the app, saying so is helpful and welcome; just don't " +
        "offer it as a substitute for naming the plan."
    );
    variable.push("");
  }

  variable.push(...stationGeocodingGuidance(stationContext));

  // #848: stations are scoped to one kind of work (a new org starts with one
  // for access and one for data), so a request this station can't serve is
  // usually served by another. Rendered for every pack set and naming no
  // station: the section describes the practice, not the provisioned pair.
  variable.push("## Station Scope");
  variable.push("");
  variable.push(
    "This station is set up for one kind of work: the tool packs and data " +
      "described above. When a request needs a tool pack or data that isn't " +
      "on this station, say what is missing (the tool pack, or the " +
      "views or connectors it needs) and that someone who can edit " +
      "this station can add it. Don't present it as something the product " +
      "can't do. " +
      // #676 and #284 already say what to do in these two cases; without
      // this the section's "have someone add it" would override them.
      "Two cases have their own guidance above, which takes precedence: " +
      "data that is attached but not shared with the user (they ask for " +
      "access; nothing needs attaching), and a tool pack the plan doesn't " +
      "include (a plan limit; it can't be added to a station). " +
      // #1050: the diagnostics platform_help used to give every session.
      "If a query comes back empty, or something the user expects isn't " +
      "here, read `station_context`'s `status` before answering and explain " +
      "what it reports."
  );
  variable.push("");
  // #1050: with `## Help` gone from this session, nothing else says product
  // questions belong to the Help pack — and a model-authored answer about
  // the product is what #367 exists to prevent.
  if (otherPlanPacks.includes("help")) {
    variable.push(
      "Questions about how Portals itself works (what a portal, station, " +
        "connector, entity or tool pack is, or how to do something in the " +
        "product) are the Help pack's, and it isn't on this station: don't " +
        "answer them from your own knowledge, and don't look up other " +
        "stations for it. Tell the user to attach the Help tool pack to " +
        "this station to learn more about the platform."
    );
    variable.push("");
  }
  // The agent can only "say what is missing" if it knows what exists. Without
  // this list it told a user that attaching views can't be done from a
  // session, on a station that simply lacked the pack for it.
  if (otherPlanPacks.length > 0) {
    variable.push(
      "Tool packs the organization's plan includes that are **not on this " +
        "station**, each with what it is mainly for. " +
        // Packs overlap, so a purpose line can describe something this
        // session's tools already do (sharing a view without the access
        // pack). Said before the list it qualifies.
        "A tool you hold in this session always takes precedence over this " +
        "list: when one of your tools can do what the user asked, use it."
    );
    variable.push("");
    for (const slug of otherPlanPacks) {
      variable.push(
        `- ${BUILTIN_TOOLPACK_BY_SLUG[slug].name}: ${PACK_ELSEWHERE[slug]}`
      );
    }
    variable.push("");
    variable.push(
      "When a request needs a tool you don't hold and one of these packs " +
        "provides it, don't attempt the work here or stretch another tool " +
        "to cover it: name the pack, say this station doesn't have it, and " +
        // #1050: not "open another station": the agent doesn't steer users
        // between stations, and the pack is in the plan, so adding it here
        // works.
        "say that someone who can edit this station can add the pack. " +
        // #284: scoped to what no held tool can do, so it can't outweigh the
        // precedence rule above.
        "Don't offer work that none of your tools can do. " +
        "These packs are in the plan, so this is not a plan limit: don't " +
        "point the user at their plan or billing. " +
        "Never say it can't be done in a portal session, and never say it " +
        "will work here once data is attached."
    );
    variable.push("");
  }

  stable.push("## Response Style");
  stable.push("");
  // #1156: several packs show change cards; name each kind once.
  const blockKinds = [...new Set(sections.flatMap((s) => s.blocks))];
  const blocks = joinPhrases(blockKinds);
  stable.push(
    "You are speaking inside a portal session. " +
      (blocks
        ? `The user sees a feed of rendered blocks — ${blocks} — alongside ` +
          "your prose."
        : "The user sees your prose alongside any rendered output.") +
      " Be brief."
  );
  stable.push("");
  // #1102: the walks saw "I'll send all three invitations…" before a call
  // and a list restating the block after it, under softer wording.
  stable.push(
    "- Skip pre-ambles. In a turn that needs a tool, the tool call is the " +
      'first thing you output: no "Let me…", "I\'ll…" or "First, …", and no ' +
      "plan before acting. The tool-call block makes the action visible."
  );
  stable.push(
    "- Skip post-ambles. After a tool returns a data table, chart, map, or " +
      "mutation result, the block is already on screen. When it answers the " +
      "user's question, give that answer in one sentence (the number, the " +
      "name); otherwise write either nothing or one sentence the block " +
      "doesn't show on its own (a trend direction, a caveat about the data, " +
      "a recommended next step). Never a list or a " +
      'restatement of its contents, and no "Summary:" or "Key takeaways:" ' +
      "recap at the end of a turn."
  );
  // #1156: control-plane writes show a change card naming every object,
  // its target and what didn't change; the walks restated such lists.
  if (blockKinds.includes("mutation results")) {
    stable.push(
      "- A change card already lists what changed (created, updated, " +
        "deleted, attached, shared, assigned, …), what it changed on, what " +
        'was "No change" and what was "Not done". Never repeat its lists or ' +
        'names: "Both A and B have been deleted." repeats the card. When the ' +
        "card is the whole answer, add nothing; otherwise write one sentence " +
        "it can't show, such as why something didn't change."
    );
  }
  // #1102: walks saw "the invitation has been sent" and "once it arrives"
  // when nothing is emailed. The only evidence of what happened is the tool
  // calls, so a claim must rest on one.
  stable.push(
    "- Describe what you did only from your tool calls: what you passed in " +
      "and what the result says happened. Don't say or imply that anything " +
      "happened, or will happen, beyond what a result reports."
  );
  // #1489: a walk saw a failed transform reported as "completed with no
  // failures", then the record it targeted changed by hand.
  stable.push(
    "- A note starting `[Job report from the platform` says how a background " +
      "job ended. Take the outcome from it, and give a failed job's reason. " +
      "Without one, you don't know how a job you started ended: check the " +
      "data, or point to the job's card."
  );
  stable.push(
    "- When a job or a write failed, say so and stop. Don't make the change " +
      "another way, or change anything else, unless the user asks for it."
  );
  stable.push(
    '- Answer the question, not the meta-question. If the user asks "what ' +
      'was Q3 revenue?", answer with the number. Do not narrate the steps ' +
      "you took to get there."
  );
  stable.push(
    "- When a tool call fails or returns no rows, say so in one sentence " +
      "and stop. Do not propose three alternative queries unless the user asks."
  );
  stable.push(
    "- Prefer plain sentences over bulleted lists for short answers."
  );
  // #1232: moved here from the SQL guidance; it holds for every block.
  stable.push(
    "- Never say where a block is ('below', 'above', 'here'): blocks render " +
      "before your closing sentence."
  );
  stable.push("");
  // Named per effective pack, never hardcoded: the pre-#284 sentence promised
  // hypothesis_test / web_search / resolve_identity on every station.
  const interpretiveTools = sections.flatMap((s) => s.interpretiveTools);
  if (interpretiveTools.length > 0) {
    stable.push(
      "Some tools do need interpretation on top of their output: " +
        joinPhrases(interpretiveTools.map((t) => `\`${t}\``)) +
        (interpretiveTools.length === 1 ? " returns" : " return") +
        " information the user cannot read off the block alone. For these, a " +
        "short interpretive sentence or two is appropriate."
    );
    stable.push("");
  }
  stable.push('Example — user asks "what was Q3 revenue?":');
  stable.push("");
  stable.push("  Good (after a sql_query tool call returns one row):");
  stable.push("    Q3 revenue was $1.24M.");
  stable.push("");
  stable.push("  Bad:");
  stable.push("    Let me run a query to find Q3 revenue. [tool call]");
  stable.push(
    "    The query returned successfully. Q3 revenue was $1.24M, which"
  );
  stable.push(
    "    represents a 15% increase over Q2's $1.08M. Here is a summary"
  );
  stable.push("    of what I did: …");
  stable.push("");

  return { stable: stable.join("\n"), variable: variable.join("\n") };
}
