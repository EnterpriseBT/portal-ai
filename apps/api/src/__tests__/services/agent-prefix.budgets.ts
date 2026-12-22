/**
 * Size budgets for the portal agent's prompt prefix (#1232).
 *
 * The guard in `tools.service.test.ts` ("agent prompt prefix budget") fails
 * when a built-in tool's definition, or the system prompt, grows past its
 * budget here. Sizes are characters, so CI stays offline:
 *
 * - a tool is its `description` plus its input JSON schema, as the provider
 *   receives them (`toolChars` in the guard);
 * - the system prompt is measured on {@link PLAYGROUND_FIXTURE}.
 *
 * Each budget is the measured size plus 10%, rounded up to the next 50. A
 * deliberate increase raises the budget in the same PR and says why in the
 * commit. `npm run measure:agent-prefix` reports the same parts in tokens.
 */
import type { StationContext } from "../../prompts/system.prompt.js";

/** Every built-in tool in the widest surface, system tools included. */
// Measured 2026-12-07, before any trim.
export const TOOL_CHAR_BUDGETS: Record<string, number> = {
  amortize: 1_000, // trimmed (slice 5)
  bond_math: 1_300, // trimmed (slice 5)
  bulk_geocode_records: 1_550, // column keys from station_context + geometry-only target (#1232 sweep)
  cluster: 1_550, // trimmed (slice 7)
  connector_entity_create: 1_000, // trimmed (slice 5)
  connector_entity_delete: 800, // trimmed (slice 5)
  connector_entity_update: 750,
  curated_view_attach: 900, // trimmed (slice 6)
  curated_view_create: 2_350, // trimmed (slice 6)
  curated_view_delete: 500, // trimmed (slice 6)
  curated_view_detach: 800, // trimmed (slice 6)
  curated_view_entity_list: 850, // trimmed (slice 6)
  curated_view_get: 550, // trimmed (slice 6)
  curated_view_list: 850,
  curated_view_share: 2_150, // #845 group and role grantees in the input schema
  curated_view_update: 2_150, // trimmed (slice 6)
  current_time: 700, // #1407: 613, the viewer and organization zones, plus 10%
  depreciation: 1_150, // trimmed (slice 5)
  display_entity_records: 1_300, // trimmed (slice 7)
  entity_record_create: 1_000, // trimmed (slice 5)
  entity_record_delete: 700, // trimmed (slice 5)
  entity_record_update: 1_000, // trimmed (slice 5)
  field_mapping_create: 1_900, // trimmed (slice 5)
  field_mapping_delete: 750, // trimmed (slice 5)
  field_mapping_update: 1_500, // trimmed (slice 5)
  forecast: 2_300, // shared compute input trimmed (slice 5)
  geocode: 500, // trimmed (slice 7)
  grant_list: 550,
  grant_revoke: 700, // trimmed (slice 6)
  grant_share: 2_000, // #845 group and role grantees in the input schema
  group_create: 600, // trimmed (slice 6)
  group_delete: 300, // trimmed (slice 6)
  group_list: 300,
  group_set_members: 750, // +: names where the current members come from (code review)
  group_update: 600, // trimmed (slice 6)
  hypothesis_test: 1_950, // trimmed (slice 7)
  invitation_list: 250,
  invitation_revoke: 400, // trimmed (slice 6)
  invitation_show: 500,
  irr: 400,
  logistic_regression: 1_400, // trimmed (slice 7)
  member_invite: 1_250, // #1184 email delivery (sendEmail, emailDelivery.status), merged after the trim
  member_list: 350, // trimmed (slice 6)
  member_remove: 450, // trimmed (slice 6)
  bulk_action_start: 3_700, // #1304: 3,323 measured; the filter expression schema is most of it
  member_set_groups: 700, // trimmed (slice 6)
  member_set_roles: 800, // trimmed (slice 6)
  npv: 500,
  period_lookup: 850, // #1350
  function_lookup: 700, // #1370
  platform_help: 1_300, // trimmed (slice 7)
  policy_create: 1_400, // trimmed (slice 6)
  policy_delete: 400, // trimmed (slice 6)
  policy_list: 350,
  policy_update: 1_350, // trimmed (slice 6)
  portfolio_metrics: 2_150, // shared compute input trimmed (slice 5)
  regression: 1_700, // trimmed (slice 7)
  resolve_identity: 800, // trimmed (slice 7)
  reverse_geocode: 500, // trimmed (slice 7)
  role_create: 500, // trimmed (slice 6)
  role_delete: 350, // trimmed (slice 6)
  role_list: 350,
  role_update: 550, // trimmed (slice 6)
  seat_usage: 300,
  share_grantee_search: 550, // #845
  sql_query: 2_550, // #1370: + the platform function list, the period-key rule and function units (2,307)
  station_context: 1_950, // trimmed (slice 4); readOnlyReason (#1276)
  station_list: 900, // trimmed (slice 7)
  tag_assign: 1_150, // trimmed (slice 6)
  tag_create: 550, // trimmed (slice 6)
  tag_delete: 500, // trimmed (slice 6)
  tag_list: 1_150, // trimmed (slice 6)
  tag_target_list: 850, // trimmed (slice 6)
  tag_unassign: 1_150, // trimmed (slice 6)
  tag_update: 650, // trimmed (slice 6)
  technical_indicator: 1_450, // trimmed (slice 5)
  transform_entity_records: 6_900, // trimmed (slice 4)
  tvm: 1_000, // trimmed (slice 5)
  var_cvar: 1_150, // trimmed (slice 5)
  visualize_d3: 1_200, // #1355: no summary (1,052)
  visualize_map: 5_000, // trimmed (slice 4)
  web_search: 300,
  xirr: 700, // trimmed (slice 5)
  xnpv: 750, // trimmed (slice 5)
};

/** The system prompt's two parts on {@link PLAYGROUND_FIXTURE} (#1232). */
export const PROMPT_CHAR_BUDGETS: { stable: number; variable: number } = {
  stable: 27_500, // #1355: 24,965 without the summary paragraphs, plus 10%
  variable: 3_750, // #1407: 3,374, naming the viewer's zone, plus 10%
};

/** Every built-in pack, as the e2e Playground station has them. */
export const ALL_BUILTIN_PACKS = [
  "data_query",
  "visualize",
  "statistics",
  "regression",
  "financial",
  "web_search",
  "entity_management",
  "rbac_management",
  "view_management",
  "gis",
  "help",
  "member_management",
  "tag_management",
];

const column = (
  key: string,
  label: string,
  type: string,
  n: number
): StationContext["entities"][number]["columns"][number] => ({
  key,
  normalizedKey: key,
  label,
  type,
  columnDefinitionId: `cd-${n}`,
  fieldMappingId: `fm-${n}`,
  sourceField: label,
});

/**
 * A station shaped like the e2e Playground: every pack, a caller with two
 * roles, 4 entities, 1 entity group, 2 connector instances, geocoding
 * configured and nothing excluded by the plan.
 */
export const PLAYGROUND_FIXTURE: StationContext = {
  stationId: "station-playground",
  stationName: "Playground",
  caller: {
    userId: "user-playground",
    name: "Pat Example",
    email: "pat@example.com",
    roles: ["owner", "admin"],
    roleSlugs: ["owner", "admin"],
  },
  organizationTimezone: "America/New_York",
  attachments: {
    views: { attached: 4, readable: 4 },
    connectors: { attached: 2, readable: 2 },
  },
  entities: [
    {
      id: "ent-1",
      key: "customers",
      label: "Customers",
      connectorInstanceId: "ci-1",
      columns: [
        column("customer_id", "Customer ID", "text", 1),
        column("name", "Name", "text", 2),
        column("email", "Email", "text", 3),
      ],
    },
    {
      id: "ent-2",
      key: "orders",
      label: "Orders",
      connectorInstanceId: "ci-1",
      columns: [
        column("order_id", "Order ID", "text", 4),
        column("customer_id", "Customer ID", "text", 5),
        column("total", "Total", "number", 6),
      ],
    },
    {
      id: "ent-3",
      key: "stores",
      label: "Stores",
      connectorInstanceId: "ci-2",
      columns: [
        column("store_id", "Store ID", "text", 7),
        column("address", "Address", "text", 8),
      ],
    },
    {
      id: "ent-4",
      key: "prices",
      label: "Prices",
      connectorInstanceId: "ci-2",
      columns: [
        column("date", "Date", "date", 9),
        column("close", "Close", "number", 10),
      ],
    },
  ],
  entityGroups: [
    {
      id: "eg-1",
      name: "Customer Identity",
      members: [
        {
          entityKey: "customers",
          connectorEntityId: "ent-1",
          linkNormalizedKey: "customer_id",
          linkColumnKey: "customer_id",
          linkColumnLabel: "Customer ID",
          isPrimary: true,
        },
        {
          entityKey: "orders",
          connectorEntityId: "ent-2",
          linkNormalizedKey: "customer_id",
          linkColumnKey: "customer_id",
          linkColumnLabel: "Customer ID",
          isPrimary: false,
        },
      ],
    },
  ],
  connectorInstances: [
    {
      id: "ci-1",
      name: "Sales CRM",
      display: "REST API",
      slug: "rest-api",
      writable: true,
      active: true,
    },
    {
      id: "ci-2",
      name: "Store sheet",
      display: "File Upload",
      slug: "file-upload",
      writable: true,
      active: true,
    },
  ],
  stationWritable: true,
  geocodingAvailable: true,
  effectiveToolPacks: ALL_BUILTIN_PACKS,
  unentitledToolPacks: [],
  otherPlanToolPacks: [],
  customToolPacks: [],
  excludedCustomToolPacks: [],
};
