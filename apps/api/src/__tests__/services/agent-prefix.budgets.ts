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
  bulk_geocode_records: 1450,
  cluster: 1_750, // shared compute input trimmed (slice 5)
  connector_entity_create: 1_000, // trimmed (slice 5)
  connector_entity_delete: 800, // trimmed (slice 5)
  connector_entity_update: 750,
  curated_view_attach: 1200,
  curated_view_create: 2450,
  curated_view_delete: 550,
  curated_view_detach: 900,
  curated_view_entity_list: 900,
  curated_view_get: 600,
  curated_view_list: 850,
  curated_view_share: 1950,
  curated_view_update: 2200,
  current_time: 550,
  depreciation: 1_150, // trimmed (slice 5)
  display_entity_records: 1900,
  entity_record_create: 1_000, // trimmed (slice 5)
  entity_record_delete: 700, // trimmed (slice 5)
  entity_record_update: 1_000, // trimmed (slice 5)
  field_mapping_create: 1_900, // trimmed (slice 5)
  field_mapping_delete: 750, // trimmed (slice 5)
  field_mapping_update: 1_500, // trimmed (slice 5)
  forecast: 2_300, // shared compute input trimmed (slice 5)
  geocode: 550,
  grant_list: 550,
  grant_revoke: 800,
  grant_share: 1650,
  group_create: 700,
  group_delete: 400,
  group_list: 300,
  group_set_members: 750, // +88: the read-first rule moved in (slice 3)
  group_update: 650,
  hypothesis_test: 2350,
  invitation_list: 250,
  invitation_revoke: 450,
  invitation_show: 500,
  irr: 400,
  logistic_regression: 1_550, // shared compute input trimmed (slice 5)
  member_invite: 850,
  member_list: 500,
  member_remove: 500,
  member_set_groups: 750, // +88: the read-first rule moved in (slice 3)
  member_set_roles: 1_050, // +88: the read-first rule moved in (slice 3)
  npv: 500,
  platform_help: 1550,
  policy_create: 1450,
  policy_delete: 450,
  policy_list: 350,
  policy_update: 1450,
  portfolio_metrics: 2_150, // shared compute input trimmed (slice 5)
  regression: 2_000, // shared compute input trimmed (slice 5)
  resolve_identity: 850,
  reverse_geocode: 550,
  role_create: 550,
  role_delete: 450,
  role_list: 350,
  role_update: 600,
  seat_usage: 300,
  sql_query: 1_500, // trimmed (slice 4)
  station_context: 1_700, // trimmed (slice 4)
  station_list: 1000,
  tag_assign: 1300,
  tag_create: 600,
  tag_delete: 550,
  tag_list: 1300,
  tag_target_list: 1050,
  tag_unassign: 1300,
  tag_update: 700,
  technical_indicator: 1_450, // trimmed (slice 5)
  transform_entity_records: 6_900, // trimmed (slice 4)
  tvm: 1_000, // trimmed (slice 5)
  var_cvar: 1_150, // trimmed (slice 5)
  visualize_d3: 1350,
  visualize_map: 5_000, // trimmed (slice 4)
  web_search: 300,
  xirr: 700, // trimmed (slice 5)
  xnpv: 750, // trimmed (slice 5)
};

/** The system prompt's two parts on {@link PLAYGROUND_FIXTURE} (#1232). */
export const PROMPT_CHAR_BUDGETS: { stable: number; variable: number } = {
  stable: 27_800,
  variable: 3_350,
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
    },
    {
      id: "ci-2",
      name: "Store sheet",
      display: "File Upload",
      slug: "file-upload",
      writable: true,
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
