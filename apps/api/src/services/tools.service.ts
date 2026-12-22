/**
 * Tool Service — orchestrates tool registration for stations.
 *
 * Each tool is defined in its own class under `tools/`. This service
 * builds the full tool set for a station based on its enabled tool packs.
 */

/* global AbortController */

import { type Tool } from "ai";

import { AnalyticsService } from "./analytics.service.js";
import { DbService } from "./db.service.js";
import { TierService } from "./tier.service.js";
import { EntitlementService } from "./entitlement.service.js";
import { AiModelSelectionService } from "./ai-model-selection.service.js";
import {
  registerCostResolver,
  wrapWithCostGate,
  type GateableTool,
} from "./cost-gate.service.js";
import {
  wrapWithModelOutputCap,
  type ModelOutputTool,
} from "./model-output.util.js";
import {
  PermissionService,
  type PermissionContext,
} from "./permission.service.js";
import { wrapWithLockGate } from "./lock-gate.service.js";
import { BulkActionStartTool } from "../tools/bulk-action-start.tool.js";
import { wrapWithInputCharacterGate } from "./input-character-gate.service.js";
import { wrapWithHandleAccessGate } from "./handle-access-gate.service.js";
import { wrapWithPermissionGate } from "./permission-gate.service.js";
import { createLogger } from "../utils/logger.util.js";
import { scopeEntityGroupsToEntities } from "../utils/entity-group-scope.util.js";
import {
  PortalSqlService,
  userPrincipal,
  stationScope,
} from "./portal-sql.service.js";
import {
  SystemToolSlugSchema,
  type CostHint,
  type OrgRole,
  type SystemToolSlug,
  type ToolCapability,
} from "@portalai/core/models";

// Tool classes
import { SqlQueryTool } from "../tools/sql-query.tool.js";
import { DisplayEntityRecordsTool } from "../tools/display-entity-records.tool.js";
import { StationContextTool } from "../tools/station-context.tool.js";
import { PlatformHelpTool } from "../tools/platform-help.tool.js";
import {
  VisualizeD3Tool,
  VISUALIZE_D3_UNITS_PER_CALL,
} from "../tools/visualize-d3.tool.js";
import { VisualizeMapTool } from "../tools/visualize-map.tool.js";
import { GeocodeTool } from "../tools/geocode.tool.js";
import { ReverseGeocodeTool } from "../tools/reverse-geocode.tool.js";
import { BulkGeocodeRecordsTool } from "../tools/bulk-geocode-records.tool.js";
import { registerGeocodingCostResolvers } from "./geocoding/cost-resolvers.js";
import { ResolveIdentityTool } from "../tools/resolve-identity.tool.js";
import { ClusterTool } from "../tools/cluster.tool.js";
import { HypothesisTestTool } from "../tools/hypothesis-test.tool.js";
import { RegressionTool } from "../tools/regression.tool.js";
import { LogisticRegressionTool } from "../tools/logistic-regression.tool.js";
import { ForecastTool } from "../tools/forecast.tool.js";
import { TechnicalIndicatorTool } from "../tools/technical-indicator.tool.js";
import { NpvTool } from "../tools/npv.tool.js";
import { IrrTool } from "../tools/irr.tool.js";
import { TvmTool } from "../tools/tvm.tool.js";
import { XnpvTool } from "../tools/xnpv.tool.js";
import { XirrTool } from "../tools/xirr.tool.js";
import { DepreciationTool } from "../tools/depreciation.tool.js";
import { VarCvarTool } from "../tools/var-cvar.tool.js";
import { PortfolioMetricsTool } from "../tools/portfolio-metrics.tool.js";
import { BondMathTool } from "../tools/bond-math.tool.js";
import { AmortizeTool } from "../tools/amortize.tool.js";
import { WebSearchTool } from "../tools/web-search.tool.js";
import { WebhookTool } from "../tools/webhook.tool.js";
import { EntityRecordCreateTool } from "../tools/entity-record-create.tool.js";
import { EntityRecordUpdateTool } from "../tools/entity-record-update.tool.js";
import { EntityRecordDeleteTool } from "../tools/entity-record-delete.tool.js";
import { ConnectorEntityCreateTool } from "../tools/connector-entity-create.tool.js";
import { ConnectorEntityUpdateTool } from "../tools/connector-entity-update.tool.js";
import { ConnectorEntityDeleteTool } from "../tools/connector-entity-delete.tool.js";
import { FieldMappingCreateTool } from "../tools/field-mapping-create.tool.js";
import { FieldMappingUpdateTool } from "../tools/field-mapping-update.tool.js";
import { FieldMappingDeleteTool } from "../tools/field-mapping-delete.tool.js";
import { CurrentTimeTool } from "../tools/current-time.tool.js";
import { PeriodLookupTool } from "../tools/period-lookup.tool.js";
import { FunctionLookupTool } from "../tools/function-lookup.tool.js";
import { TransformEntityRecordsTool } from "../tools/transform-entity-records.tool.js";
import {
  PolicyListTool,
  PolicyCreateTool,
  PolicyUpdateTool,
  PolicyDeleteTool,
} from "../tools/rbac/policy.tool.js";
import {
  RoleListTool,
  RoleCreateTool,
  RoleUpdateTool,
  RoleDeleteTool,
} from "../tools/rbac/role.tool.js";
import {
  GroupListTool,
  GroupCreateTool,
  GroupUpdateTool,
  GroupDeleteTool,
  GroupSetMembersTool,
} from "../tools/rbac/group.tool.js";
import {
  MemberListTool,
  MemberSetRolesTool,
  MemberSetGroupsTool,
  MemberRemoveTool,
  SeatUsageTool,
} from "../tools/rbac/member.tool.js";
import { ShareGranteeSearchTool } from "../tools/rbac/share-grantee.tool.js";
import {
  GrantShareTool,
  GrantRevokeTool,
  GrantListTool,
} from "../tools/rbac/grant.tool.js";
import {
  InvitationListTool,
  InvitationRevokeTool,
  InvitationShowTool,
  MemberInviteTool,
} from "../tools/rbac/invitation.tool.js";
import { CuratedViewListTool } from "../tools/curated-views/curated-view-list.tool.js";
import { TagListTool } from "../tools/tags/tag-list.tool.js";
import { TagTargetListTool } from "../tools/tags/tag-target-list.tool.js";
import { TagCreateTool } from "../tools/tags/tag-create.tool.js";
import { TagUpdateTool } from "../tools/tags/tag-update.tool.js";
import { TagDeleteTool } from "../tools/tags/tag-delete.tool.js";
import { TagAssignTool } from "../tools/tags/tag-assign.tool.js";
import { TagUnassignTool } from "../tools/tags/tag-unassign.tool.js";
import { CuratedViewEntityListTool } from "../tools/curated-views/curated-view-entity-list.tool.js";
import { CuratedViewGetTool } from "../tools/curated-views/curated-view-get.tool.js";
import { CuratedViewCreateTool } from "../tools/curated-views/curated-view-create.tool.js";
import { CuratedViewUpdateTool } from "../tools/curated-views/curated-view-update.tool.js";
import { CuratedViewDeleteTool } from "../tools/curated-views/curated-view-delete.tool.js";
import { CuratedViewShareTool } from "../tools/curated-views/curated-view-share.tool.js";
import { CuratedViewAttachTool } from "../tools/curated-views/curated-view-attach.tool.js";
import { CuratedViewDetachTool } from "../tools/curated-views/curated-view-detach.tool.js";
import { StationListTool } from "../tools/curated-views/station-list.tool.js";
import { resolveStationCapabilities } from "../utils/resolve-capabilities.util.js";
import { signRequest } from "../utils/webhook-signing.util.js";
import {
  guardedFetch,
  OutboundFetchBlockedError,
} from "../utils/guarded-fetch.util.js";
import { blockedToApiError } from "./toolpack-registration.service.js";
import { environment } from "../environment.js";
import { geocodingTools } from "../utils/geocoding-tools.util.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";

const logger = createLogger({ module: "tools-service" });

/**
 * Read a fetch response body as text, aborting if the cumulative
 * size exceeds `maxBytes`. Used to prevent a misbehaving toolpack
 * from streaming gigabytes into memory.
 */
async function readResponseTextWithCap(
  response: Response,
  maxBytes: number
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    throw new ApiError(
      502,
      ApiCode.TOOLPACK_RUNTIME_TOO_LARGE,
      `Runtime response exceeds ${maxBytes} bytes`
    );
  }

  const reader = response.body?.getReader();
  if (!reader) {
    // No streaming reader (e.g. test mock returning a synthetic response).
    // Fall back to text() with a post-read size check.
    const text = await response.text();
    if (text.length > maxBytes) {
      throw new ApiError(
        502,
        ApiCode.TOOLPACK_RUNTIME_TOO_LARGE,
        `Runtime response exceeds ${maxBytes} bytes`
      );
    }
    return text;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore — we're about to throw
      }
      throw new ApiError(
        502,
        ApiCode.TOOLPACK_RUNTIME_TOO_LARGE,
        `Runtime response exceeds ${maxBytes} bytes`
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WEBHOOK_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WebhookImplementation {
  type: "webhook";
  url: string;
  headers?: Record<string, string>;
  /**
   * Phase-6 per-toolpack HMAC signing secret. When present, every
   * outbound runtime POST is signed (X-Portalai-Timestamp,
   * -Webhook-Id, -Signature: v1=<hex>) so the toolpack server can
   * verify the request came from us. Built-in tools omit this —
   * they're not webhook calls in the same sense.
   */
  signingSecret?: string;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** What a system tool's builder gets: the session's scope. */
export interface SystemToolContext {
  stationId: string;
  organizationId: string;
  userId: string;
  viewerTimeZone?: string;
}

/**
 * #1370: every system tool's builder, keyed by slug. Exhaustive, so a new
 * system tool without a builder fails type-check. The always-available ones
 * are built for every session; the rest only as a declared companion
 * (`buildCompanions`). Nothing else builds a system tool.
 */
export const SYSTEM_TOOL_BUILDERS: Record<
  SystemToolSlug,
  (ctx: SystemToolContext) => Tool
> = {
  current_time: (ctx) =>
    new CurrentTimeTool().build(ctx.organizationId, {
      viewerTimeZone: ctx.viewerTimeZone,
    }),
  // #1350: the org's named periods ("Q2", "FY2027", "Sprint 14").
  period_lookup: (ctx) => new PeriodLookupTool().build(ctx.organizationId),
  station_context: (ctx) =>
    new StationContextTool().build(
      ctx.stationId,
      ctx.organizationId,
      ctx.userId
    ),
  function_lookup: () => new FunctionLookupTool().build(),
};

/**
 * #1370: builds each companion the built tools declare, once. Explicit
 * composition: a tool that tells the agent to call another declares it in its
 * capability's `companions`, and the companion comes with it; a station
 * without such a tool doesn't get it. Runs after every pack and custom tool is
 * built and the write gate has dropped what it drops.
 */
export function buildCompanions(
  tools: Record<string, Tool>,
  capabilities: Readonly<Record<string, ToolCapability>>,
  ctx: SystemToolContext
): void {
  for (const name of Object.keys(tools)) {
    for (const slug of capabilities[name]?.companions ?? []) {
      tools[slug] ??= SYSTEM_TOOL_BUILDERS[slug](ctx);
    }
  }
}

/** All built-in tool names — used to detect webhook name conflicts. */
export const BUILTIN_TOOL_NAMES = new Set<string>([
  "current_time",
  "period_lookup",
  "function_lookup",
  "station_context",
  "platform_help",
  "sql_query",
  "display_entity_records",
  "visualize_d3",
  "visualize_map",
  "geocode",
  "reverse_geocode",
  "bulk_geocode_records",
  "resolve_identity",
  "cluster",
  "hypothesis_test",
  "regression",
  "logistic_regression",
  "forecast",
  "technical_indicator",
  "npv",
  "irr",
  "tvm",
  "xnpv",
  "xirr",
  "depreciation",
  "var_cvar",
  "portfolio_metrics",
  "bond_math",
  "amortize",
  "web_search",
  "entity_record_create",
  "entity_record_update",
  "entity_record_delete",
  "connector_entity_create",
  "connector_entity_update",
  "connector_entity_delete",
  "field_mapping_create",
  "field_mapping_update",
  "field_mapping_delete",
  "transform_entity_records",
  // entity_management + member_management (#1304)
  "bulk_action_start",
  // rbac_management (#629)
  "policy_list",
  "policy_create",
  "policy_update",
  "policy_delete",
  "role_list",
  "role_create",
  "role_update",
  "role_delete",
  "group_list",
  "group_create",
  "group_update",
  "group_delete",
  "group_set_members",
  "member_list",
  "share_grantee_search",
  "member_set_roles",
  "member_set_groups",
  "grant_share",
  "grant_revoke",
  "grant_list",
  "member_invite",
  "invitation_list",
  "invitation_show",
  "invitation_revoke",
  "member_remove",
  "seat_usage",
  "curated_view_list",
  "curated_view_entity_list",
  "curated_view_get",
  "curated_view_create",
  "curated_view_update",
  "curated_view_delete",
  "curated_view_share",
  "curated_view_attach",
  "curated_view_detach",
  "station_list",
  // tag_management (#1071)
  "tag_list",
  "tag_target_list",
  "tag_create",
  "tag_update",
  "tag_delete",
  "tag_assign",
  "tag_unassign",
]);

export class ToolService {
  // -----------------------------------------------------------------------
  // Static look-ups
  // -----------------------------------------------------------------------

  /** Re-exported for any caller still going via the class. */
  static readonly PACK_TOOL_NAMES = BUILTIN_TOOL_NAMES;

  /**
   * Look up a tool's bulkDispatch metadata by name (#85 Phase 4).
   * Returns the metadata + a closed-over executor when:
   *   - the tool exists in the station's analytics tools, AND
   *   - its toolpack descriptor declares `bulkDispatch` metadata.
   * Returns null otherwise; the bulk-transform processor surfaces a
   * typed error to the caller in that case.
   *
   * Resolves built-in toolpacks first, then organization (webhook)
   * toolpacks. A webhook tool can declare `bulkDispatch` on its
   * schema-endpoint definition (see
   * `ToolpackToolDefinitionSchema.bulkDispatch`); when present, the
   * dispatcher uses the runtime endpoint as the executor.
   */
  static async lookupBulkDispatchable(
    toolName: string,
    organizationId: string,
    stationId: string,
    userId: string
  ): Promise<{
    executor: (input: Record<string, unknown>) => Promise<unknown>;
    metadata: import("@portalai/core/registries").BulkDispatchMetadata;
  } | null> {
    // 1. Built-in toolpacks — descriptor inspection only; the
    //    executor goes through the per-station tool registration
    //    (handles auth + injects stationId/orgId/userId).
    const { BUILTIN_TOOLPACKS } = await import("@portalai/core/registries");
    let builtinDescriptor:
      | import("@portalai/core/registries").ToolpackTool
      | null = null;
    for (const pack of BUILTIN_TOOLPACKS) {
      const found = pack.tools.find((t) => t.name === toolName);
      if (found) {
        builtinDescriptor = found;
        break;
      }
    }

    if (builtinDescriptor) {
      if (!builtinDescriptor.bulkDispatch) return null;
      const tools = await ToolService.buildAnalyticsTools(
        organizationId,
        stationId,
        userId
      );
      const aiTool = tools[toolName];
      if (!aiTool) return null;
      const executor = async (input: Record<string, unknown>) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return await (aiTool as any).execute(input, {
          toolCallId: `bulk-dispatch-${Date.now()}`,
          messages: [],
          abortSignal: new AbortController().signal,
        });
      };
      return { executor, metadata: builtinDescriptor.bulkDispatch };
    }

    // 2. Organization (webhook) toolpacks — scan org packs enabled
    //    for this station. The dispatch executor goes through the
    //    runtime endpoint via `callWebhook` (HMAC + auth headers
    //    handled at the seam).
    const stationToolpacks =
      await DbService.repository.stationToolpacks.findByStationId(stationId);
    const orgToolpackIds = stationToolpacks
      .map((r) => r.organizationToolpackId)
      .filter((id): id is string => id !== null);
    if (orgToolpackIds.length === 0) return null;

    const orgToolpacks =
      await DbService.repository.organizationToolpacks.findManyByIds(
        orgToolpackIds,
        { organizationId }
      );

    for (const pack of orgToolpacks) {
      const tool = pack.tools.find((t) => t.name === toolName);
      if (!tool) continue;
      if (!tool.bulkDispatch) return null;
      // `authHeaders` is encrypted-at-rest in the DB type
      // (`string | null`) but the repository decrypts it to a
      // `Record<string, string> | null` on read. The Select-row
      // type signature still claims the raw shape, so cast at the
      // boundary.
      const decryptedHeaders = pack.authHeaders as unknown as Record<
        string,
        string
      > | null;
      const implementation: WebhookImplementation = {
        type: "webhook",
        url: pack.endpoints.runtime,
        headers: decryptedHeaders ?? undefined,
        signingSecret: pack.signingSecret,
      };
      const executor = async (input: Record<string, unknown>) => {
        return await ToolService.callWebhook(implementation, {
          tool: toolName,
          input,
        });
      };
      // #121 child I (gate 3): the cost-ack gate reads `costHint` from the
      // tool's declared capability when present, falling back to the legacy
      // `bulkDispatch.costHint`. capability is the taxonomy source of truth.
      const metadata = {
        ...tool.bulkDispatch,
        costHint: tool.capability?.costHint ?? tool.bulkDispatch.costHint,
      };
      return { executor, metadata };
    }

    return null;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * POST to a webhook URL with auth headers, a 30 s timeout, optional
   * HMAC signing, and a streaming response size cap, through
   * `guardedFetch` (#931): every connection is checked against non-public
   * addresses and any redirect is refused, as an ApiError from
   * `blockedToApiError`. Returns the parsed JSON response.
   */
  static async callWebhook(
    implementation: WebhookImplementation,
    input: Record<string, unknown>
  ): Promise<unknown> {
    const bodyString = JSON.stringify(input);
    const signedHeaders =
      implementation.signingSecret && !environment.TOOLPACK_DISABLE_SIGNING
        ? signRequest(implementation.signingSecret, bodyString)
        : ({} as Record<string, string>);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);

    try {
      let response: Response;
      try {
        response = await guardedFetch(
          implementation.url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(implementation.headers ?? {}),
              ...signedHeaders,
            },
            body: bodyString,
            signal: controller.signal,
          },
          { redirects: "refuse" }
        );
      } catch (err) {
        if (err instanceof OutboundFetchBlockedError) {
          throw blockedToApiError(implementation.url, err);
        }
        throw err;
      }

      if (!response.ok) {
        throw new Error(
          `Webhook returned ${response.status}: ${response.statusText}`
        );
      }

      const text = await readResponseTextWithCap(
        response,
        environment.TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES
      );
      try {
        return JSON.parse(text);
      } catch {
        throw new ApiError(
          502,
          ApiCode.TOOLPACK_RUNTIME_INVALID,
          "Toolpack runtime response was not valid JSON"
        );
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Build all analytics tools for a station based on its enabled tool packs.
   */
  static async buildAnalyticsTools(
    organizationId: string,
    stationId: string,
    userId: string,
    /**
     * Portal id whose context owns this tools record. Threaded through
     * to tools that need to bind themselves to the calling portal
     * session (`transform_entity_records` is the first such tool;
     * its terminal hook needs to know which portal to notify on job
     * completion). Optional for back-compat with non-portal callers
     * (tests, scratch scripts); production always supplies it.
     */
    portalId?: string,
    /** #1407: the zone of the browser that sent the turn, when it sent one. */
    options: { viewerTimeZone?: string } = {}
  ): Promise<Record<string, Tool>> {
    const repo = DbService.repository;

    // Load station and validate packs
    const station = await repo.stations.findById(stationId);
    if (!station) throw new Error(`Station not found: ${stationId}`);

    const enabledRows = await repo.stationToolpacks.findByStationId(stationId);
    const builtinSlugs = enabledRows
      .map((r) => r.builtinSlug)
      .filter((s): s is string => s !== null);
    const customPackIds = enabledRows
      .map((r) => r.organizationToolpackId)
      .filter((id): id is string => id !== null);

    // #367: a station with no packs configured is NOT an error. This used to
    // throw here, before the always-available block below — so such a station
    // got no tools at all, not even `current_time`, and the session failed
    // outright. It is also exactly the station whose user needs orientation.
    // Falling through yields the system-tools-only session the code already
    // produces when every configured pack is unentitled (see the note below).

    // #214 tier entitlements: availability is a projection of the org's
    // tier row — resolved HERE, inside the builder, so every construction
    // path is covered by construction (guarded by the entitlement guard
    // tests). Fail-closed by shape: no resolvable policy ⇒ the builder
    // fails with the session (a DB outage already does); an org row that
    // can't be found falls back to the default tier's entitlements.
    // Note: a station whose every configured pack is unentitled legitimately
    // builds a session with system tools only — as does a station with no
    // packs configured at all (#367 removed the throw that used to reject
    // that case before the system tools were even attached).
    const org = await repo.organizations.findById(organizationId);
    const policy = await TierService.resolveTier(org ?? { tier: "" });
    const entitledCustomPackIds = policy.entitlements.customToolpacks
      ? customPackIds
      : [];

    // #284: the configured→effective split (and the unknown-slug warn) moved
    // to EntitlementService, which the station write guard, buildStationContext,
    // and the station_context tool also read. Same behavior, one definition.
    const { effective: toolPacks } = await EntitlementService.splitBuiltinPacks(
      organizationId,
      builtinSlugs
    );
    // Station-enabled ∩ tier-entitled packs only. System tools are attached
    // below by their `alwaysAvailable` capability (#121), not via pack
    // membership — never gated by entitlements.
    const enabledPacks = new Set<string>(toolPacks);

    // Load station data into memory
    const stationData = await AnalyticsService.loadStation(
      stationId,
      organizationId
    );

    const tools: Record<string, Tool> = {};

    // #629: the caller's permission context, resolved once per session. Used by
    // the rbac_management pack's tools (each routes to a self-gating RBAC
    // service) and by the per-caller tool-authorization gate below. `loadSet`
    // unions roles ∪ direct grants ∪ group memberships.
    const callerRoles =
      (await DbService.repository.userRole.findEffectiveRoleNames(
        userId,
        organizationId
      )) as OrgRole[];
    const permissionContext: PermissionContext = {
      userId,
      organizationId,
      roles: callerRoles,
    };

    // #169 cost gate: track org-hosted (custom) tool names + their declared
    // costHint so the wrap can tag them `costBearer: "organization"` (never
    // charged — the who-pays rule) while surfacing their advisory cost class.
    const customToolNames = new Set<string>();
    const customCostHint: Record<string, CostHint> = {};

    // Capability projections (#121): the enablement + enforcement gates
    // below read declared capability instead of slug/name hardcodes.
    const {
      SYSTEM_TOOL_CAPABILITIES,
      ALL_TOOL_CAPABILITIES,
      isWriteGated,
      TOOL_AUTHORIZATION,
    } = await import("@portalai/core/registries");

    // -------------------------------------------------------------------
    // Always-available system tools (#121: driven by the `alwaysAvailable`
    // capability — replaces the SYSTEM_TOOL_PACKS slug constant).
    // -------------------------------------------------------------------
    // System tools every portal session needs:
    //   - `current_time` — temporal context for resolving relative
    //     expressions ("today", "next week") against the org's timezone.
    //   - `station_context` — on-demand lookup of attached entities,
    //     connector instances, column inventory, and capabilities.
    //   - `period_lookup` — the org's named periods (#1350).
    // #1370: built from SYSTEM_TOOL_BUILDERS; a system tool that isn't
    // always available waits to be a declared companion (buildCompanions).
    const systemToolContext: SystemToolContext = {
      stationId,
      organizationId,
      userId,
      viewerTimeZone: options.viewerTimeZone,
    };
    for (const slug of SystemToolSlugSchema.options) {
      if (SYSTEM_TOOL_CAPABILITIES[slug].alwaysAvailable) {
        tools[slug] = SYSTEM_TOOL_BUILDERS[slug](systemToolContext);
      }
    }

    // -------------------------------------------------------------------
    // Pack: help (#1050) — in-session answers about the product (#367).
    // Attached explicitly; every tier is entitled to it and it's free.
    // -------------------------------------------------------------------
    if (enabledPacks.has("help")) {
      tools.platform_help = new PlatformHelpTool().build();
    }

    // -------------------------------------------------------------------
    // Pack: data_query
    // -------------------------------------------------------------------
    if (enabledPacks.has("data_query")) {
      // userId + portalId enable the job-tier escalation (#130 E1b);
      // both are present for production portal callers, absent for
      // non-portal callers (tools then run synchronous-only).
      tools.sql_query = new SqlQueryTool().build(
        stationId,
        organizationId,
        userId,
        portalId
      );
      tools.display_entity_records = new DisplayEntityRecordsTool().build(
        stationId,
        organizationId,
        userId
      );
      // #658: offered only when the caller can see at least one group (every
      // member granted, every link column readable — the same scoping
      // station_context shows). The tool re-resolves grants on each call.
      if (stationData.entityGroups.length > 0) {
        try {
          const { views } = await PortalSqlService.resolveGrantedViewColumns(
            stationScope(stationId),
            organizationId,
            userPrincipal(userId)
          );
          if (
            scopeEntityGroupsToEntities(stationData.entityGroups, views)
              .length > 0
          ) {
            tools.resolve_identity = new ResolveIdentityTool().build(
              stationId,
              organizationId,
              userId,
              stationData.entityGroups
            );
          }
        } catch (err) {
          // Fail closed: an unresolvable caller gets no identity resolution.
          logger.warn(
            { stationId, userId, error: err },
            "Could not resolve granted views; resolve_identity not registered"
          );
        }
      }
    }

    // -------------------------------------------------------------------
    // Pack: visualize (#269) — D3 visualization via a dedicated Opus
    // codegen sub-call. Its own pack so it can be tier-gated / priced
    // independently of data_query.
    // -------------------------------------------------------------------
    if (enabledPacks.has("visualize")) {
      // #499: charge the measured cost ratio, not the class default of 1 —
      // idempotent registration, same shape as the geocoding resolvers below.
      // #1181: while chart codegen runs on the org's own provider account the
      // org pays the model, so the call costs the flat 1 unit. The calling
      // org comes from the resolver's context (the registry is process-wide);
      // an unreadable account charges the platform's rate.
      registerCostResolver(
        "visualize_d3",
        async (_input, { organizationId }) => {
          const account = await AiModelSelectionService.accountFor(
            organizationId,
            "chart_codegen"
          ).catch(() => "platform" as const);
          return account === "org" ? 1 : VISUALIZE_D3_UNITS_PER_CALL;
        }
      );
      tools.visualize_d3 = new VisualizeD3Tool().build(
        stationId,
        organizationId,
        userId
      );
    }

    // -------------------------------------------------------------------
    // Pack: gis (#314) — the map renderer. Spatial math is agent-authored
    // `ST_*` SQL through sql_query (#316 substrate); this pack ships only
    // `visualize_map`, the one thing SQL can't do. Free (no codegen).
    // -------------------------------------------------------------------
    if (enabledPacks.has("gis")) {
      tools.visualize_map = new VisualizeMapTool().build(
        stationId,
        organizationId,
        userId
      );
      // Geocoding (#315) needs a provider key: build() itself throws on a
      // missing key (the web_search precedent), and the guard keeps a keyless
      // env from taking down the free, keyless visualize_map. The rule lives
      // in geocodingTools(), which the system prompt reads too (#615). The
      // zero-unit cache resolvers are registered idempotently.
      const geocoding = geocodingTools({ gis: true, inPortal: !!portalId });
      if (geocoding.geocode) {
        registerGeocodingCostResolvers();
        tools.geocode = new GeocodeTool().build();
        tools.reverse_geocode = new ReverseGeocodeTool().build();
        // Bulk-column geocode is an async job (ack + lock + progress); only
        // wired when the portal is known (production always supplies it).
        if (geocoding.bulkGeocode && portalId) {
          tools.bulk_geocode_records = new BulkGeocodeRecordsTool().build(
            portalId,
            stationId,
            organizationId,
            userId
          );
        }
      }
    }

    // -------------------------------------------------------------------
    // Pack: statistics
    // -------------------------------------------------------------------
    if (enabledPacks.has("statistics")) {
      // Pure compute tools (#114): data arrives as input (a sql_query
      // handle or inline rows), so build() takes no station context.
      // descriptive stats / correlation / outliers / group-by are expressed
      // directly in `sql_query` (Postgres aggregates + window functions) —
      // removed from the reduce tier in #130 E2.
      tools.cluster = new ClusterTool().build();
      tools.hypothesis_test = new HypothesisTestTool().build();
    }

    // -------------------------------------------------------------------
    // Pack: regression
    // -------------------------------------------------------------------
    if (enabledPacks.has("regression")) {
      // Pure compute tools (#114): data arrives as input (a sql_query
      // handle or inline rows), so build() takes no station context.
      // trend / changepoint / decompose are expressed directly in `sql_query`
      // (date_trunc + regr_*, CUSUM window frames, moving-average windows) —
      // removed from the reduce tier in #130 E2.
      tools.regression = new RegressionTool().build();
      tools.logistic_regression = new LogisticRegressionTool().build();
      tools.forecast = new ForecastTool().build();
    }

    // -------------------------------------------------------------------
    // Pack: financial
    // -------------------------------------------------------------------
    if (enabledPacks.has("financial")) {
      // Data-dependent financial tools are pure compute (#114): data
      // arrives as input (a sql_query handle or inline rows), so build()
      // takes no station context. The pure-math tools (npv, irr, …) never
      // read the backend and already take no args.
      // sharpe_ratio / max_drawdown / rolling_returns are expressed directly
      // in `sql_query` (cumulative-product, running-max, and lag() window
      // functions) — removed from the reduce tier in #130 E2.
      tools.technical_indicator = new TechnicalIndicatorTool().build(
        stationId,
        organizationId,
        userId
      );
      tools.npv = new NpvTool().build();
      tools.irr = new IrrTool().build();
      tools.tvm = new TvmTool().build();
      tools.xnpv = new XnpvTool().build();
      tools.xirr = new XirrTool().build();
      tools.depreciation = new DepreciationTool().build();
      tools.amortize = new AmortizeTool().build();
      tools.var_cvar = new VarCvarTool().build();
      tools.portfolio_metrics = new PortfolioMetricsTool().build();
      tools.bond_math = new BondMathTool().build();
    }

    // -------------------------------------------------------------------
    // Pack: web_search
    // -------------------------------------------------------------------
    if (enabledPacks.has("web_search")) {
      tools.web_search = new WebSearchTool().build();
    }

    // -------------------------------------------------------------------
    // Pack: entity_management
    // -------------------------------------------------------------------
    if (enabledPacks.has("entity_management")) {
      // Write tools are built here; the capability-driven write gate below
      // (#121) removes them when no attached connector instance permits
      // writes — replacing the pack-level `hasWrite` wrapper.
      // #641: creating tools record the portal session as provenance.
      tools.entity_record_create = new EntityRecordCreateTool().build(
        stationId,
        organizationId,
        userId,
        portalId ?? null
      );
      tools.entity_record_update = new EntityRecordUpdateTool().build(
        stationId,
        userId
      );
      tools.entity_record_delete = new EntityRecordDeleteTool().build(
        stationId,
        userId
      );
      tools.connector_entity_create = new ConnectorEntityCreateTool().build(
        stationId,
        userId,
        portalId ?? null
      );
      tools.connector_entity_update = new ConnectorEntityUpdateTool().build(
        stationId,
        userId
      );
      tools.connector_entity_delete = new ConnectorEntityDeleteTool().build(
        stationId,
        userId
      );
      tools.field_mapping_create = new FieldMappingCreateTool().build(
        stationId,
        organizationId,
        userId,
        portalId ?? null
      );
      tools.field_mapping_update = new FieldMappingUpdateTool().build(
        stationId,
        organizationId,
        userId
      );
      tools.field_mapping_delete = new FieldMappingDeleteTool().build(
        stationId,
        organizationId,
        userId
      );
      // transform_entity_records: only registered when portalId
      // is known (production callers always supply it).
      if (portalId) {
        tools.transform_entity_records = new TransformEntityRecordsTool().build(
          portalId,
          stationId,
          organizationId,
          userId
        );
      }
    }

    // -------------------------------------------------------------------
    // Pack: rbac_management (#629)
    // -------------------------------------------------------------------
    // The agent-facing companion to the RBAC admin UI. Each tool routes to a
    // self-gating RBAC service (entitlement + member.role.assign + statement
    // boundary), so a caller who lacks the permission — or an org without
    // custom-RBAC entitlement — gets a surfaced TOOL_PERMISSION_DENIED via the
    // gate's catch-403. The pack is baseline-entitled on every tier; the
    // per-tool service gate is the real enforcement.
    if (enabledPacks.has("rbac_management")) {
      tools.policy_list = new PolicyListTool().build(permissionContext);
      tools.policy_create = new PolicyCreateTool().build(
        permissionContext,
        portalId ?? null
      );
      tools.policy_update = new PolicyUpdateTool().build(permissionContext);
      tools.policy_delete = new PolicyDeleteTool().build(permissionContext);
      tools.role_list = new RoleListTool().build(permissionContext);
      tools.role_create = new RoleCreateTool().build(
        permissionContext,
        portalId ?? null
      );
      tools.role_update = new RoleUpdateTool().build(permissionContext);
      tools.role_delete = new RoleDeleteTool().build(permissionContext);
      tools.group_list = new GroupListTool().build(permissionContext);
      tools.group_create = new GroupCreateTool().build(
        permissionContext,
        portalId ?? null
      );
      tools.group_update = new GroupUpdateTool().build(permissionContext);
      tools.group_delete = new GroupDeleteTool().build(permissionContext);
      tools.group_set_members = new GroupSetMembersTool().build(
        permissionContext
      );
      tools.member_set_groups = new MemberSetGroupsTool().build(
        permissionContext
      );
      tools.grant_share = new GrantShareTool().build(permissionContext);
      tools.grant_revoke = new GrantRevokeTool().build(permissionContext);
      tools.grant_list = new GrantListTool().build(permissionContext);
    }

    // #645: the member roster is one tool listed in both rbac_management and
    // view_management (to resolve "share with Jane" to a userId), built once
    // when either pack is on.
    if (
      enabledPacks.has("rbac_management") ||
      enabledPacks.has("view_management") ||
      enabledPacks.has("member_management")
    ) {
      tools.member_list = new MemberListTool().build(permissionContext);
    }

    // #845: who to share with (members, the team, groups, roles), one tool
    // listed in both sharing packs, built once when either is on.
    if (
      enabledPacks.has("rbac_management") ||
      enabledPacks.has("view_management")
    ) {
      tools.share_grantee_search = new ShareGranteeSearchTool().build(
        permissionContext
      );
    }

    // #847: setting a member's roles is shared by rbac_management and
    // member_management (it needs member.role.assign, not custom RBAC), so
    // it's one definition, built once when either is on.
    if (
      enabledPacks.has("rbac_management") ||
      enabledPacks.has("member_management")
    ) {
      tools.member_set_roles = new MemberSetRolesTool().build(
        permissionContext
      );
    }

    // #1304: bulk actions over records (entity_management) and over members
    // and invitations (member_management) are one tool, built once when
    // either is on. BulkActionService checks the action's own permission and
    // the job lock, as POST /api/bulk-actions does.
    if (
      enabledPacks.has("entity_management") ||
      enabledPacks.has("member_management")
    ) {
      tools.bulk_action_start = new BulkActionStartTool().build(
        portalId ?? null,
        stationId,
        permissionContext,
        enabledPacks
      );
    }

    // -------------------------------------------------------------------
    // Pack: member_management (#847)
    // -------------------------------------------------------------------
    // The roster half of Settings → Members. Each tool wraps the SeatService
    // method the Settings routes call, which checks its own permission; a
    // refusal surfaces as TOOL_PERMISSION_DENIED (the gate's catch-403) or a
    // relayable { error, code }. Control-plane (`writes:[]`), always entitled.
    if (enabledPacks.has("member_management")) {
      tools.member_invite = new MemberInviteTool().build(permissionContext);
      tools.invitation_list = new InvitationListTool().build(permissionContext);
      tools.invitation_show = new InvitationShowTool().build(permissionContext);
      tools.invitation_revoke = new InvitationRevokeTool().build(
        permissionContext
      );
      tools.member_remove = new MemberRemoveTool().build(permissionContext);
      tools.seat_usage = new SeatUsageTool().build(permissionContext);
    }

    // -------------------------------------------------------------------
    // Pack: view_management (#645)
    // -------------------------------------------------------------------
    // The agent-facing companion to the Views page. Each tool routes to
    // CuratedViewService / GrantService, which run the routes' own checks;
    // a refusal surfaces as TOOL_PERMISSION_DENIED (the gate's catch-403) or
    // TOOL_TARGET_NOT_FOUND. Control-plane (`writes:[]`), so the tools stay
    // on read-only stations. Attach/detach (#1036) go through
    // StationAttachmentService, the attach routes' own path, and know the
    // session's station: the default target, and the one whose request-cached
    // view set they drop so sql_query sees the change this turn.
    if (enabledPacks.has("view_management")) {
      tools.curated_view_list = new CuratedViewListTool().build(
        permissionContext
      );
      tools.curated_view_get = new CuratedViewGetTool().build(
        permissionContext
      );
      tools.curated_view_entity_list = new CuratedViewEntityListTool().build(
        permissionContext
      );
      tools.curated_view_create = new CuratedViewCreateTool().build(
        permissionContext,
        portalId ?? null
      );
      tools.curated_view_update = new CuratedViewUpdateTool().build(
        permissionContext
      );
      tools.curated_view_delete = new CuratedViewDeleteTool().build(
        permissionContext
      );
      tools.curated_view_share = new CuratedViewShareTool().build(
        permissionContext
      );
      const viewSession = { stationId, portalId: portalId ?? null };
      tools.station_list = new StationListTool().build(
        permissionContext,
        viewSession
      );
      tools.curated_view_attach = new CuratedViewAttachTool().build(
        permissionContext,
        viewSession
      );
      tools.curated_view_detach = new CuratedViewDetachTool().build(
        permissionContext,
        viewSession
      );
    }

    // -------------------------------------------------------------------
    // Pack: tag_management (#1071)
    // -------------------------------------------------------------------
    // The agent-facing companion to the Tags page and each object's Tags
    // section. Each tool routes to EntityTagService / TagAssignmentService,
    // which run the routes' own checks; a refusal surfaces as
    // TOOL_PERMISSION_DENIED (the gate's catch-403) or TOOL_TARGET_NOT_FOUND.
    // Control-plane (`writes:[]`), so the tools stay on read-only stations,
    // and tags take no job lock (the routes declare `locks: none`).
    if (enabledPacks.has("tag_management")) {
      tools.tag_list = new TagListTool().build(permissionContext);
      tools.tag_target_list = new TagTargetListTool().build(permissionContext);
      tools.tag_create = new TagCreateTool().build(
        permissionContext,
        portalId ?? null
      );
      tools.tag_update = new TagUpdateTool().build(permissionContext);
      tools.tag_delete = new TagDeleteTool().build(permissionContext);
      tools.tag_assign = new TagAssignTool().build(permissionContext);
      tools.tag_unassign = new TagUnassignTool().build(permissionContext);
    }

    // -------------------------------------------------------------------
    // Custom toolpacks (#214: skipped entirely when the tier's
    // customToolpacks entitlement is false — registrations stay untouched,
    // their tools simply never construct; they reactivate on upgrade.)
    // -------------------------------------------------------------------
    if (entitledCustomPackIds.length > 0) {
      const customPacks = await repo.organizationToolpacks.findManyByIds(
        entitledCustomPackIds,
        {
          organizationId,
        }
      );
      for (const pack of customPacks) {
        for (const tool of pack.tools) {
          if (tool.name in tools) {
            throw new Error(
              `Tool "${tool.name}" is provided by more than one enabled toolpack on this station`
            );
          }
          // #169 who-pays: org-hosted tools are never charged Portal units,
          // but a metered/expensive one may cost the *organization* per call.
          // Surface that to the agent as advisory context on the description
          // (not a server gate — there's no Portal cost to enforce).
          const declaredCost =
            (tool.capability?.costHint as CostHint | undefined) ?? "free";
          const description =
            declaredCost === "metered" || declaredCost === "expensive"
              ? `${tool.description}\n\nNote: this is an organization-provided tool and may be costly to run (your organization is billed for its use); call it only when it directly serves the request.`
              : tool.description;
          tools[tool.name] = new WebhookTool(
            tool.name,
            description,
            tool.parameterSchema as Record<string, unknown>,
            {
              type: "webhook",
              url: pack.endpoints.runtime,
              headers:
                (pack.authHeaders as Record<string, string> | null) ??
                undefined,
              signingSecret: pack.signingSecret,
            },
            stationId,
            // #124: the declared consumption tiers the runtime's data delivery
            // (none → inline; bounded → records-in-body; streaming →
            // pull-on-read). Validated ≤ the widened gate at registration.
            tool.capability?.consumption,
            organizationId,
            // #161: the declared production drives the output write-grant
            // (rows + onLarge:handle → the webhook can stage a result handle),
            // independent of the input consumption tier.
            tool.capability?.production,
            // #694: binds the handle a webhook stages to this user.
            userId
          ).build();
          customToolNames.add(tool.name);
          customCostHint[tool.name] = declaredCost;
        }
      }
    }

    // Capability-driven write gate (#121): drop any tool that declares a
    // write when no attached connector instance permits writes. Replaces
    // the pack-level `hasWrite` block; per-tool, so it covers any write
    // tool in any pack. Custom webhook tools carry no capability yet
    // (child I) and never write, so they are unaffected.
    const writeGated = Object.keys(tools).filter((name) => {
      const cap = ALL_TOOL_CAPABILITIES[name];
      return cap !== undefined && isWriteGated(cap);
    });
    if (writeGated.length > 0) {
      const stationCaps = await resolveStationCapabilities(stationId);
      const hasWrite = stationCaps.some((sc) => sc.capabilities.write);
      if (!hasWrite) {
        for (const name of writeGated) delete tools[name];
      }
    }

    // #1370: the system tools the built tools declare as companions.
    buildCompanions(tools, ALL_TOOL_CAPABILITIES, systemToolContext);

    // #169 cost gate: wrap every tool's execute so each call charges/denies
    // against the org's tier allocation. `free` + org-hosted (custom) tools
    // short-circuit inside the gate; the guard test asserts none is un-wrapped.
    //
    // #811: applied FIRST, so it wraps innermost. Each wrap replaces `execute`,
    // so the last applied runs first. The cost gate commits a charge for any
    // result that resolves, and its admission spends a rate-window slot, so
    // every gate that can refuse (lock, permission, input characters) must sit
    // outside it. The guard test asserts no refusal reaches admission.
    wrapWithCostGate(
      tools as unknown as Record<string, GateableTool>,
      // #179: station/portal ride the wrap ctx so committed charges carry
      // their ledger context.
      { organizationId, userId, stationId, portalId },
      (name) => {
        const isCustom = customToolNames.has(name);
        const capability = isCustom ? undefined : ALL_TOOL_CAPABILITIES[name];
        // #184: an application-paid tool with no capability entry falls through
        // to costHint "free" and is never charged. The registry + type system
        // make this unreachable for a declared built-in, so this only fires for
        // a future app tool wired into buildAnalyticsTools without a capability
        // — surface it loudly rather than leak the charge. (Custom tools are
        // org-paid and legitimately have no entry, so they never warn.)
        if (!isCustom && !capability) {
          logger.warn(
            { tool: name },
            "cost gate: application-paid tool has no capability entry; defaulting costHint=free — verify it is registered in ALL_TOOL_CAPABILITIES"
          );
        }
        return {
          costBearer: isCustom ? "organization" : "application",
          costHint: isCustom
            ? (customCostHint[name] ?? "free")
            : (capability?.costHint ?? "free"),
          // #183: async-job tools (resultKind "progress", e.g.
          // transform_entity_records) charge in their job processor on job
          // success — the wrap must not commit on enqueue-return. Sync tools
          // (everything else) commit in the wrap after execute resolves.
          deferChargeToJob: !isCustom && capability?.resultKind === "progress",
        };
      }
    );

    // #769 job lock: every write tool runs inside JobLockService.withUnlocked
    // for its items' targets (or enqueues exclusively), and a running job in
    // scope refuses it with a typed ENTITY_LOCKED_BY_JOB result. Applied after
    // the cost gate, so outside it (a refusal never reaches admission), and
    // before the permission gate, so inside it (an unauthorized caller never
    // learns a job is running).
    wrapWithLockGate(
      tools as unknown as Record<string, GateableTool>,
      { organizationId },
      (name) => TOOL_AUTHORIZATION[name]
    );

    // #629 per-caller tool-authorization gate: authorize every write the agent
    // attempts against the caller's RBAC (roles ∪ grants ∪ groups), per object,
    // and surface any denial as a typed refusal. The context was resolved once
    // above (shared with the rbac_management pack). Applied after the lock and
    // cost gates, so outside both: a denied call never reaches admission.
    const permissionSet = await PermissionService.loadSet(permissionContext);
    wrapWithPermissionGate(
      tools as unknown as Record<string, GateableTool>,
      permissionSet,
      { organizationId, userId },
      (name) => TOOL_AUTHORIZATION[name]
    );

    // #805: a NUL in a built-in tool's input is refused with a typed result.
    // Applied after (so outside) the cost gate, which charges any result that
    // resolves: a refusal from inside it would be charged. The guard test
    // asserts no refused call reaches admission.
    wrapWithInputCharacterGate(
      tools as unknown as Record<string, GateableTool>,
      (name) => customToolNames.has(name)
    );

    // #1038: a tool handed a query handle reads its rows by id with no check
    // of its own. Every call naming one is checked against the handle route's
    // rules (org, owner, current view access) first, custom tools included.
    // Outside the cost gate like the gates above, so a refusal is never
    // charged; the guard test asserts both.
    wrapWithHandleAccessGate(tools as unknown as Record<string, GateableTool>, {
      organizationId,
      userId,
    });

    // #726: what the model reads of each result is byte-capped (the stream,
    // persistence and the widget keep the full result). Beside the cost gate,
    // so no tool, built-in or custom, skips it; the guard test asserts it.
    wrapWithModelOutputCap(tools as unknown as Record<string, ModelOutputTool>);

    logger.info(
      {
        stationId,
        toolCount: Object.keys(tools).length,
        packs: toolPacks,
        customPackIds,
      },
      "Analytics tools built"
    );

    return tools;
  }
}
