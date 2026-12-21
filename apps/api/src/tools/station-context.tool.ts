import { z } from "zod";
import { tool } from "ai";

import { OrganizationTimeZoneService } from "../services/organization-time-zone.service.js";

import { AnalyticsService } from "../services/analytics.service.js";
import { DbService } from "../services/db.service.js";
import { EntitlementService } from "../services/entitlement.service.js";
import { loadConnectorInstanceContexts } from "../services/portal.service.js";
import { scopeEntityGroupsToEntities } from "../utils/entity-group-scope.util.js";
import {
  PortalSqlService,
  userPrincipal,
  stationScope,
} from "../services/portal-sql.service.js";
import {
  StationDiagnosticsService,
  type StationSituation,
} from "../services/station-diagnostics.service.js";
import { TierService } from "../services/tier.service.js";
import { createLogger } from "../utils/logger.util.js";
import { resolveEntityCapabilities } from "../utils/resolve-capabilities.util.js";
import { Tool } from "../types/tools.js";

/**
 * `station_context` (#97).
 *
 * Returns the authoritative, on-demand view of everything attached to
 * the current station: entities (with their full column inventory —
 * including the `c_<…>` wide-column names — capabilities, and
 * connector-entity ids), connector instances, and entity groups.
 *
 * A system tool, built for every session regardless of the station's packs.
 * Since #1050 it also always reports the organization and the station's
 * `status` (the diagnostics `platform_help` uses), so a session without the
 * Help pack can still explain an empty answer. The agent should
 * call it whenever it needs a `connectorEntityId`,
 * `connectorInstanceId`, `columnDefinitionId`, `fieldMappingId`, or
 * wide-column name to pass to another tool — never invent friendly
 * names, never ask the user.
 */

const logger = createLogger({ module: "station-context-tool" });

/**
 * #1050: the plan the org's entitlements resolve to — `TierService`'s
 * (cached) policy, which maps an unknown or blank slug to the default tier —
 * with its display name from the tier row. Fail-soft: a failed read names the
 * slug rather than failing the call.
 */
async function resolvePlan(
  org: { tier: string } | undefined
): Promise<{ slug: string; displayName: string }> {
  if (!org) return { slug: "(unknown)", displayName: "(unknown)" };
  let slug = org.tier || "(unknown)";
  try {
    slug = (await TierService.resolveTier(org)).tier;
    const row = await DbService.repository.tiers.findBySlug(slug);
    return { slug, displayName: row?.displayName ?? slug };
  } catch (error) {
    logger.warn(
      { error, tier: org.tier },
      "station_context could not read the plan"
    );
    return { slug, displayName: slug };
  }
}

const InputSchema = z.object({
  entityKeys: z
    .array(z.string())
    .optional()
    .describe(
      "Return only these entities, by `key` (the view) or `entityKey`. Omit for all."
    ),
  include: z
    .array(
      z.enum([
        "entities",
        "connectorInstances",
        "entityGroups",
        "capabilities",
        "columnDefinitions",
        "toolPacks",
      ])
    )
    .optional()
    .describe(
      "Sections to return; omit for all. `organization` and `status` always come back. " +
        "`['entities']` gives a smaller response."
    ),
});

interface StationContextResponse {
  station: {
    id: string;
    name: string;
    timezone: string;
  };
  /** #1050: the organization the session belongs to, and its plan. */
  organization: { name: string; plan: { slug: string; displayName: string } };
  /**
   * #1050: why this station may be returning thin or empty answers, from the
   * same diagnostics `platform_help` uses. Always present, so a session
   * without the Help pack can still explain "no records are imported yet".
   */
  status: {
    situation: StationSituation;
    packsEffective: string[];
    attachments: { missing: string | null; inaccessible: string | null };
    hasRecords: boolean;
    planExcludedPacks: string | null;
  };
  entities?: Array<{
    id: string;
    key: string;
    /** The connector entity's own key; a view's `key` can differ. */
    entityKey: string;
    label: string;
    connectorInstanceId: string;
    connectorInstanceName: string | null;
    capabilities?: {
      read: boolean;
      write: boolean;
      push: boolean;
      /** #1276: why writes are off, when it isn't the connector's flags. */
      readOnlyReason?: string;
    };
    columns: Array<{
      normalizedKey: string;
      /** Null while the column isn't in the SQL table yet. */
      wideColumnName: string | null;
      label: string;
      type: string;
      columnDefinitionId: string;
      fieldMappingId: string;
      sourceField: string;
    }>;
  }>;
  /** Requested `entityKeys` that matched no view or entity (#1232). */
  unmatchedEntityKeys?: string[];
  /** Every view and entity key on the station, given with an unmatched key. */
  availableEntityKeys?: string[];
  connectorInstances?: Array<{
    id: string;
    name: string;
    display: string;
    slug: string;
  }>;
  entityGroups?: Array<{
    id: string;
    name: string;
    members: Array<{
      entityKey: string;
      connectorEntityId: string;
      linkColumnKey: string;
      linkColumnLabel: string;
      linkNormalizedKey: string;
      isPrimary: boolean;
    }>;
  }>;
  /**
   * The organization's column-definition catalog — the curated set
   * of columns the agent maps to. `field_mapping_create` takes a
   * `columnDefinitionId` from this list; the agent has no
   * `column_definition_create` tool, so when a needed column isn't here it
   * surfaces the gap rather than inventing one. Distinct from an entity's
   * `columns` (which are the definitions already bound to that entity).
   */
  columnDefinitions?: Array<{
    columnDefinitionId: string;
    key: string;
    label: string;
    type: string;
    description: string | null;
  }>;
  /**
   * The station's built-in tool packs, split by what the organization's plan
   * includes (#284).
   *
   * `effective` packs have live tools in this session. `unentitled` packs are
   * attached to the station but excluded by the plan — their tools do not
   * exist here, and asking for what they'd do is a plan limit, not a missing
   * product capability. Reported as a field because an agent can misread
   * prose but not a value it has to read.
   */
  toolPacks?: {
    effective: string[];
    unentitled: string[];
    /**
     * Org-registered (webhook) packs attached to this station (#306), with the
     * tools each provides. Empty when the plan excludes custom toolpacks.
     * These are LIVE tools — never report a pack listed here as unavailable,
     * and never attribute its absence to the plan.
     */
    custom: Array<{
      name: string;
      description: string | null;
      toolNames: string[];
    }>;
    /**
     * #1045: names of org-registered packs attached to this station that the
     * plan excludes. Their tools do not exist here; asking for what they'd do
     * is a plan limit, like `unentitled`.
     */
    customNotInPlan: string[];
  };
}

export class StationContextTool extends Tool<typeof InputSchema> {
  slug = "station_context";
  name = "Station Context";
  description =
    "Return the live, authoritative view of the current station: entities (with " +
    "`connectorEntityId`, `[read,write,push]` capabilities (`readOnlyReason`, when set, is why writes are off), " +
    "and each column's " +
    "`wideColumnName` (its SQL name; null until it's queryable) and `normalizedKey` (its key in record data, view " +
    "columns and geocode columns), plus `columnDefinitionId`, `fieldMappingId` and " +
    "`sourceField`; use these names exactly, never derive one), " +
    "connector instances, entity groups, the organization's `columnDefinitions` catalog, " +
    "and `toolPacks`: `effective` and `custom` packs (with their `toolNames`) have tools " +
    "in this session; `unentitled` and `customNotInPlan` ones don't. **Call this before " +
    "any tool that takes a `connectorEntityId`, `connectorInstanceId`, " +
    "`columnDefinitionId`, `fieldMappingId` or wide-column name**: never invent ids or " +
    "ask the user for them. To map a new column, pass a `columnDefinitionId` from " +
    "`columnDefinitions` to `field_mapping_create`; if none fits, say so. Always returns " +
    "`organization` (its name and plan) and `status`, which explains thin or empty " +
    "answers (no packs, views or connectors unattached or unreadable, no records yet, " +
    "packs the plan excludes).";

  get schema() {
    return InputSchema;
  }

  build(stationId: string, organizationId: string, userId: string) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { entityKeys, include } = this.validate(input);
        const sections = new Set(
          include ?? [
            "entities",
            "connectorInstances",
            "entityGroups",
            "capabilities",
            "columnDefinitions",
            "toolPacks",
          ]
        );

        // The station, the org and the diagnostics don't depend on one
        // another, so they're read together (#1050: this tool runs on most
        // agent turns).
        const [station, org, findings] = await Promise.all([
          DbService.repository.stations.findById(stationId),
          DbService.repository.organizations.findById(organizationId),
          StationDiagnosticsService.forStation(
            stationId,
            organizationId,
            userId
          ),
        ]);
        // #1407: the same resolution every org-zone reader uses.
        const { timeZone: timezone } = OrganizationTimeZoneService.fromStored(
          organizationId,
          org?.timezone
        );

        const response: StationContextResponse = {
          station: {
            id: stationId,
            name: station?.name ?? "(unknown)",
            timezone,
          },
          organization: {
            name: org?.name ?? "(unknown)",
            plan: await resolvePlan(org),
          },
          status: {
            situation: StationDiagnosticsService.situation(findings),
            packsEffective: findings.packsEffective,
            attachments: {
              missing: findings.attachmentsMissing,
              inaccessible: findings.attachmentsNoAccess,
            },
            hasRecords: findings.hasRecords,
            planExcludedPacks: findings.excludedPacks,
          },
        };

        // #284: the station's configured packs, split against the plan. Read
        // here rather than threaded in, so the tool tells the truth no matter
        // which session built it.
        if (sections.has("toolPacks")) {
          // #306: one derivation for both kinds of pack. This used to read
          // `builtinSlug` only, so a registered custom pack was invisible here
          // and the agent denied holding tools it could call.
          const { effective, unentitled, customPacks, excludedCustomPacks } =
            await EntitlementService.resolveStationPacks(
              stationId,
              organizationId
            );
          response.toolPacks = {
            effective,
            unentitled,
            custom: customPacks,
            customNotInPlan: excludedCustomPacks,
          };
        }

        // Single round-trip for entities + groups (and connector
        // instances are loaded out-of-band; cheap).
        const stationData = await AnalyticsService.loadStation(
          stationId,
          organizationId
        );

        // Capabilities are scoped to entity_management consumers but
        // cheap to compute, so we attach them whenever `capabilities`
        // (or no filter) was requested — the agent can decide what to
        // read.
        const caps = sections.has("capabilities")
          ? await resolveEntityCapabilities(stationId)
          : undefined;

        // #599: scope entities + the columnDefinitions catalog to the caller's
        // granted curated views — the SAME resolution the SQL session uses, so
        // the tool never advertises a view/column the agent can't query. An
        // admin (via `*`) resolves all attached views; a member only their
        // grants. Computed once when either section needs it.
        const needsViewScope =
          sections.has("entities") ||
          sections.has("columnDefinitions") ||
          sections.has("entityGroups");
        const viewResolution = needsViewScope
          ? await PortalSqlService.resolveGrantedViewColumns(
              stationScope(stationId),
              organizationId,
              userPrincipal(userId)
            )
          : null;

        if (sections.has("entities") && viewResolution) {
          const stationEntitiesById = new Map(
            stationData.entities.map((e) => [e.id, e])
          );
          // #1232 re-walk: a view's key can differ from its entity's
          // (`smoke_1232_sites_view` over `smoke_1232_sites`). Either finds
          // the entity, and a key that finds nothing is named back with the
          // keys that exist, so an empty answer is never read as "it has no
          // such column".
          const keysOf = (g: (typeof viewResolution.views)[number]) => [
            g.view.key,
            stationEntitiesById.get(g.view.connectorEntityId)?.key ??
              g.view.key,
          ];
          const granted = entityKeys
            ? viewResolution.views.filter((g) =>
                keysOf(g).some((k) => entityKeys.includes(k))
              )
            : viewResolution.views;
          if (entityKeys) {
            const found = new Set(granted.flatMap(keysOf));
            const unmatched = entityKeys.filter((k) => !found.has(k));
            if (unmatched.length > 0) {
              response.unmatchedEntityKeys = unmatched;
              response.availableEntityKeys = [
                ...new Set(viewResolution.views.flatMap(keysOf)),
              ];
            }
          }

          // The view key is the queryable name. Each column's SQL name comes
          // from the granted view's own columns, keyed by field mapping: the
          // same resolution the SQL session builds the view from, so the name
          // given is the one a query can use. A column the view doesn't
          // expose to the caller isn't listed, so none is listed without a
          // name. (#1232 smoke walk: looking the name up by the column
          // definition's `key` returned null whenever the mapping's normalized
          // key differed, and the agent built a name of its own.) A mapped
          // column the view shows but the wide table doesn't have yet (its
          // reconcile hasn't run) is still listed by its `normalizedKey`, with
          // a null `wideColumnName`: record tools take it, SQL can't yet.
          const entitiesOut = await Promise.all(
            granted.map(async ({ view, columns }) => {
              const viewColumnByFm = new Map(
                columns.map((c) => [c.fieldMappingId, c])
              );
              const projection =
                await DbService.repository.curatedViewFieldMappings.findByCuratedViewId(
                  view.id
                );
              const shown = (fieldMappingId: string) =>
                projection.length === 0 ||
                projection.some((p) => p.fieldMappingId === fieldMappingId);
              const e = stationEntitiesById.get(view.connectorEntityId);

              return {
                id: view.connectorEntityId,
                key: view.key,
                entityKey: e?.key ?? view.key,
                label: view.label,
                connectorInstanceId: e?.connectorInstanceId ?? "",
                connectorInstanceName: null as string | null,
                ...(caps && caps[view.connectorEntityId]
                  ? { capabilities: caps[view.connectorEntityId] }
                  : {}),
                columns: (e?.columns ?? [])
                  .filter(
                    (col) =>
                      viewColumnByFm.has(col.fieldMappingId) ||
                      shown(col.fieldMappingId)
                  )
                  .map((col) => ({
                    // The field mapping's key: what record data, view
                    // projections and geocode columns take. The column
                    // definition's own key names no input, so it isn't given.
                    normalizedKey:
                      viewColumnByFm.get(col.fieldMappingId)?.normalizedKey ??
                      col.normalizedKey,
                    wideColumnName:
                      viewColumnByFm.get(col.fieldMappingId)?.columnName ??
                      null,
                    label: col.label,
                    type: col.type,
                    // #316: geometry columns are SRID-4326 — surface it so the
                    // agent knows what to ST_Transform from / compose against.
                    // Non-geometry columns carry no SRID.
                    srid: col.type === "geometry" ? 4326 : null,
                    columnDefinitionId: col.columnDefinitionId,
                    fieldMappingId: col.fieldMappingId,
                    sourceField: col.sourceField,
                  })),
              };
            })
          );
          response.entities = entitiesOut;
        }

        const instances =
          sections.has("connectorInstances") || sections.has("entities")
            ? await loadConnectorInstanceContexts(stationId)
            : null;

        // Fill in connectorInstanceName on each entity if we loaded
        // the instances.
        if (response.entities && instances) {
          const nameById = new Map(instances.map((i) => [i.id, i.name]));
          for (const e of response.entities) {
            e.connectorInstanceName =
              nameById.get(e.connectorInstanceId) ?? null;
          }
        }

        if (sections.has("connectorInstances") && instances) {
          response.connectorInstances = instances;
        }

        if (
          sections.has("columnDefinitions") &&
          viewResolution?.set.canPerformAny("read", "column_definition")
        ) {
          // The org's column-definition catalog — the source of
          // `columnDefinitionId`s for `field_mapping_create`. The agent maps
          // to these (it can't create definitions), so surfacing them here
          // lets it set up an entity's columns instead of writing unmapped
          // records that no read path can see. #832: only the definitions the
          // caller may read (a member reads the system-seeded ones), so a
          // conditional grant never exposes the rest of the catalog.
          const set = viewResolution.set;
          const defs = (
            await DbService.repository.columnDefinitions.findByOrganizationId(
              organizationId
            )
          ).filter((d) =>
            set.can("resource.read", {
              type: "column_definition",
              id: d.id,
              createdBy: d.createdBy,
            })
          );
          response.columnDefinitions = defs.map((d) => ({
            columnDefinitionId: d.id,
            key: d.key,
            label: d.label,
            type: d.type,
            description: d.description ?? null,
          }));
        }

        if (sections.has("entityGroups")) {
          // #648: scope groups to the caller's granted views — the same
          // resolution the `entities` section uses — so ungranted entities'
          // group metadata never leaks. Fail-closed: no resolution → no groups.
          response.entityGroups = scopeEntityGroupsToEntities(
            stationData.entityGroups,
            viewResolution?.views ?? []
          ).map((g) => ({
            id: g.id,
            name: g.name,
            members: g.members.map((m) => ({
              entityKey: m.entityKey,
              connectorEntityId: m.connectorEntityId,
              linkColumnKey: m.linkColumnKey,
              linkColumnLabel: m.linkColumnLabel,
              linkNormalizedKey: m.linkNormalizedKey,
              isPrimary: m.isPrimary,
            })),
          }));
        }

        return response;
      },
    });
  }
}
