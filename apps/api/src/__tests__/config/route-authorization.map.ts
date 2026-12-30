import type { JobType } from "@portalai/core/models";

import type { LockTarget } from "../../services/job-lock.service.js";

/**
 * #685: how every mutation route (POST/PATCH/PUT/DELETE) and every SSE route
 * is authorized. #692 added every GET route: reads were never inventoried, and
 * the first inventory found by-id reads that crossed orgs. `route-authorization.test.ts` fails CI when a registered
 * route is missing here, or an entry names a route that no longer exists.
 *
 * This is a classification, not proof: each `authorized` entry names its
 * check, and the routes #685 fixed are also pinned by owner-vs-member and
 * cross-org integration tests. A new route must be added here with an honest
 * answer. If it has no server-side check yet, fix that first. Never mark a
 * route `authorized` to make the test pass.
 */

/**
 * #769: what a mutating route changes, for the job lock. `target` names the
 * object class it writes through `JobLockService.withUnlocked`; `enqueues`
 * names the scoped job it starts through `enqueueExclusive`; `none` records
 * why no running job reads or writes what it changes. Required on every
 * non-GET route.
 */
export type RouteLocks =
  | { target: LockTarget["kind"] }
  | { enqueues: JobType }
  | { none: string };

export type RouteAuthorization = (
  | { kind: "authorized"; by: string }
  | { kind: "exempt"; reason: string }
) & { locks?: RouteLocks };

export const ROUTE_AUTHORIZATION: Record<string, RouteAuthorization> = {
  "POST /api/bulk-actions": {
    kind: "authorized",
    by: "records: entity in org + readable, else 404, + write on the entity (#829) + connector write capability, re-checked per batch; members/invitations: the action's permission (member.role.assign / member.remove / member.invite), and each row through its own SeatService method (#1304)",
    locks: { enqueues: "bulk_action" },
  },
  "DELETE /api/column-definitions/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete column_definition",
    locks: { target: "columnDefinition" },
  },
  "DELETE /api/connector-entities/{connectorEntityId}/records": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it)",
    locks: { enqueues: "entity_record_clear" },
  },
  "DELETE /api/connector-entities/{connectorEntityId}/records/{recordId}": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it); record on it, else 404",
    locks: { target: "record" },
  },
  "DELETE /api/connector-entities/{connectorEntityId}/tags/{assignmentId}": {
    kind: "authorized",
    by: "entity in org + readable + write entity; tag readable; assignment on the entity (#685)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "DELETE /api/connector-entities/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.delete entity (#599, #685) + write on its connector instance (#829: directory rule)",
    locks: { target: "connectorEntity" },
  },
  "DELETE /api/connector-instances/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete connector_instance",
    locks: { target: "connectorInstance" },
  },
  "DELETE /api/connector-instances/{instanceId}/api-endpoints/{entityId}": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load (write) + entity on the instance (#685) + entity delete via ObjectAccessService (#782)",
    locks: { target: "connectorEntity" },
  },
  "DELETE /api/curated-views/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete curated_view",
    locks: { none: "curated views; no job reads or writes them" },
  },
  "DELETE /api/curated-views/{id}/attach/{stationId}": {
    kind: "authorized",
    by: "loadWritableStation (org + read + write station) + view readable (StationAttachmentService)",
    locks: { none: "station attachments; no job reads or writes them" },
  },
  "DELETE /api/entity-groups/{entityGroupId}/members/{memberId}": {
    kind: "authorized",
    by: "group in org + readable + write entity_group; member on the group (#685)",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "DELETE /api/entity-groups/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete entity_group",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "DELETE /api/entity-tags/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete tag",
    locks: { none: "tags; no job reads or writes them" },
  },
  "DELETE /api/favorites/{type}/{id}": {
    kind: "authorized",
    by: "FavoriteService: org scope + per-object resource.read on the target, else its 404; acts only on the caller's own favorite (#1072)",
    locks: {
      none: "favorites are the caller's own data; no job reads or writes them",
    },
  },
  "DELETE /api/field-mappings/{id}": {
    kind: "authorized",
    by: "loadReadableMapping (org + entity readable, else 404) + write on its entity (#829: mappings are parts of the entity)",
    locks: { target: "fieldMapping" },
  },
  "DELETE /api/grants/{id}": {
    kind: "authorized",
    by: "GrantService: object in org + resource.share + granter boundary (#621)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "DELETE /api/groups/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "DELETE /api/organization/members/{userId}": {
    kind: "authorized",
    by: "SeatService member.remove + last-owner guard",
    locks: { none: "membership; no job reads or writes it" },
  },
  "DELETE /api/units/{id}": {
    kind: "authorized",
    by: "caller's org + org.write; org-scoped load, else 404 (#1349)",
    locks: { none: "org units; no job reads or writes them (#1349)" },
  },
  "DELETE /api/organization/period-sets/{id}": {
    kind: "authorized",
    by: "caller's org + org.write; org-scoped load, else 404 (#1350)",
    locks: {
      none: "org calendar settings; no job reads or writes them (#1350)",
    },
  },
  "DELETE /api/organization/ai-credentials/{id}": {
    kind: "authorized",
    by: "caller's org + ai_credential.manage; org-scoped load, else 404 (#1181)",
    locks: { none: "org settings, no job scope (#1181)" },
  },
  "DELETE /api/organization/{id}": {
    kind: "authorized",
    by: "caller's org + org.delete",
    locks: {
      none: "OrganizationDeleteService refuses while any job in the org runs",
    },
  },
  "DELETE /api/policies/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "DELETE /api/portal-results/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete pin (#621)",
    locks: { none: "pins; no scoped job writes them" },
  },
  "DELETE /api/portals/{id}": {
    kind: "authorized",
    by: "PortalAccessService.load write/delete (#685)",
    locks: { none: "portals; no scoped job writes them" },
  },
  "DELETE /api/portals/{id}/messages": {
    kind: "authorized",
    by: "PortalAccessService.load write (#685); refuses while a turn runs (#1244)",
    locks: { none: "portal messages; no scoped job writes them" },
  },
  "DELETE /api/roles/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "DELETE /api/stations/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete station",
    locks: { none: "stations; no job reads or writes them" },
  },
  "DELETE /api/toolpacks/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.write/delete toolpack (#685)",
    locks: { none: "toolpacks; no job reads or writes them" },
  },
  "GET /api/billing/tiers": {
    kind: "authorized",
    by: "caller's current org (resolveCallerOrg membership); tiers selectable for that org only, no tenant data",
  },
  "GET /api/column-definitions": {
    kind: "authorized",
    by: "org filter + visibilityPredicate column_definition",
  },
  "GET /api/column-definitions/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read column_definition (404)",
  },
  "GET /api/column-definitions/{id}/running-jobs": {
    kind: "authorized",
    by: "org scope + read, else 404 (like the detail); lists the jobs locking entities that map it (#769)",
  },
  "GET /api/column-definitions/{id}/impact": {
    kind: "authorized",
    by: "org scope + per-object resource.read column_definition (404); counts only",
  },
  "GET /api/connector-config": {
    kind: "authorized",
    by: "login only; static non-tenant config, re-validated against a no-secrets schema",
  },
  "GET /api/connector-definitions": {
    kind: "authorized",
    by: "global catalog + visibilityPredicate connector_definition (#630)",
  },
  "GET /api/connector-definitions/{id}": {
    kind: "authorized",
    by: "per-object resource.read connector_definition, the list's rule (404) (#692)",
  },
  "GET /api/connector-entities": {
    kind: "authorized",
    by: "org filter + visibilityPredicate entity (#599)",
  },
  "GET /api/connector-entities/{connectorEntityId}/records": {
    kind: "authorized",
    by: "entity in org + readable (404) (#692); every record of it (#829: records are parts of the entity)",
  },
  "GET /api/connector-entities/{connectorEntityId}/records/count": {
    kind: "authorized",
    by: "entity in org + readable (404) (#692); every record of it (#829: records are parts of the entity)",
  },
  "GET /api/connector-entities/{connectorEntityId}/records/{recordId}": {
    kind: "authorized",
    by: "entity in org + readable (404) (#692) + record on it (#829: records are parts of the entity)",
  },
  "GET /api/connector-entities/{connectorEntityId}/tags": {
    kind: "authorized",
    by: "entity in org + readable (404); only tags the caller may read (#692)",
  },
  "GET /api/connector-entities/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity (404) (#599, #692)",
  },
  "GET /api/connector-entities/{id}/impact": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity (404); counts org-scoped (#692)",
  },
  "GET /api/connector-entities/{id}/running-jobs": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity (404); jobs queried by org",
  },
  "GET /api/connector-instances": {
    kind: "authorized",
    by: "org filter + visibilityPredicate connector_instance (#630)",
  },
  "GET /api/connector-instances/{connectorInstanceId}/layout-plan": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read (org + resource.read, 404) (#685)",
  },
  "GET /api/connector-instances/{connectorInstanceId}/layout-plan/edit-context":
    {
      kind: "authorized",
      by: "ConnectorInstanceAccessService.load read (org + resource.read, 404) (#685)",
    },
  "GET /api/connector-instances/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read connector_instance (404); credentials redacted",
  },
  "GET /api/connector-instances/{id}/impact": {
    kind: "authorized",
    by: "org scope + per-object resource.read connector_instance (404)",
  },
  "GET /api/connector-instances/{id}/running-jobs": {
    kind: "authorized",
    by: "org scope + per-object resource.read connector_instance (404)",
  },
  "GET /api/connector-instances/{instanceId}/api-endpoints": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read + rest-api slug; endpoints of that instance (#685)",
  },
  "GET /api/connector-instances/{instanceId}/api-endpoints/{entityId}": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read + endpoint entity in org and on the instance (#685)",
  },
  "GET /api/connectors/google-sheets/callback": {
    kind: "exempt",
    reason:
      "OAuth redirect, no JWT; HMAC-signed state (timing-safe, 5-min TTL) names user+org; reconnect target re-checked in that org; a new instance re-checks the owned create (#710)",
  },
  "GET /api/connectors/google-sheets/instances/{id}/sheet-slice": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read (org + resource.read, 404) (#685)",
  },
  "GET /api/connectors/microsoft-excel/callback": {
    kind: "exempt",
    reason:
      "OAuth redirect, no JWT; HMAC-signed state (timing-safe, 5-min TTL) names user+org; reconnect target re-checked in that org; a new instance re-checks the owned create (#710)",
  },
  "GET /api/connectors/microsoft-excel/instances/{id}/sheet-slice": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read (org + resource.read, 404) (#685)",
  },
  "GET /api/connectors/microsoft-excel/workbooks": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load read on ?connectorInstanceId (org + resource.read, 404)",
  },
  "GET /api/curated-views": {
    kind: "authorized",
    by: "org filter + visibilityPredicate curated_view; ?stationId in org + readable (404) (#692)",
  },
  "GET /api/curated-views/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read curated_view (404); payload scoped by CuratedViewPayloadService (#680)",
  },
  "GET /api/curated-views/{id}/records": {
    kind: "authorized",
    by: "PortalSqlService.resolveViewColumnsById: org + read curated_view + field grants",
  },
  "GET /api/docs": {
    kind: "exempt",
    reason:
      "public Swagger UI (static API documentation), mounted before jwtCheck; no tenant data",
  },
  "GET /api/docs/spec": {
    kind: "exempt",
    reason:
      "public OpenAPI JSON (static spec), mounted before jwtCheck; no tenant data",
  },
  "GET /api/entity-groups": {
    kind: "authorized",
    by: "org filter + visibilityPredicate entity_group (#630)",
  },
  "GET /api/entity-groups/{entityGroupId}/members": {
    kind: "authorized",
    by: "group in org + readable (404) (#692); members whose entity is unreadable omitted (#694)",
  },
  "GET /api/entity-groups/{entityGroupId}/members/overlap": {
    kind: "authorized",
    by: "group in org + readable; target entity in org + readable (404); target mapping in org + on it (400) (#692); counts over readable member entities and records only (#694)",
  },
  "GET /api/entity-groups/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity_group (404); members whose entity is unreadable omitted (#694)",
  },
  "GET /api/entity-groups/{id}/impact": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity_group (404)",
  },
  "GET /api/entity-groups/{id}/resolve": {
    kind: "authorized",
    by: "org scope + per-object read entity_group (404); members whose entity is unreadable omitted (#694), every record of the rest (#829)",
  },
  "GET /api/entity-tags": {
    kind: "authorized",
    by: "org filter + visibilityPredicate tag (#630)",
  },
  "GET /api/entity-tags/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read tag (404)",
  },
  "GET /api/entity-tags/{id}/objects": {
    kind: "authorized",
    by: "tag in org + resource.read tag (404); org filter + visibilityPredicate per type (#1082)",
  },
  "GET /api/field-mappings": {
    kind: "authorized",
    by: "org filter + the mapping's entity readable (#829: mappings are parts of the entity)",
  },
  "GET /api/field-mappings/{id}": {
    kind: "authorized",
    by: "loadReadableMapping: org scope + its entity readable, else 404 (#692, #829)",
  },
  "GET /api/field-mappings/{id}/impact": {
    kind: "authorized",
    by: "loadReadableMapping (404); counterpart only when its entity is readable (#692, #829)",
  },
  "GET /api/field-mappings/{id}/validate-bidirectional": {
    kind: "authorized",
    by: "loadReadableMapping (404) (#692); every record of the mapping's entity, counterpart records only when that entity is readable (#694, #829)",
  },
  "GET /api/file-uploads/sheet-slice": {
    kind: "authorized",
    by: "FileUploadAccessService.assertOwnUploadSession: uploader-only, in org (404) (#692)",
  },
  "GET /api/grants": {
    kind: "authorized",
    by: "GrantService.list: object in org + readable (404) + resource.share (#621, #692)",
  },
  "GET /api/grants/grantees": {
    kind: "authorized",
    by: "org membership (like the member list, #621); groups and roles filtered by read group / read role through visibilityPredicate (#845)",
  },
  "GET /api/groups": {
    kind: "authorized",
    by: "GroupService gate (customRbac entitlement + member.role.assign) + org-scoped list",
  },
  "GET /api/groups/mine": {
    kind: "authorized",
    by: "org membership; only the caller's own live groups in their org that they can read (#1248: the groups they may publish a pin as)",
  },
  "GET /api/groups/{id}": {
    kind: "authorized",
    by: "GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load (404)",
  },
  "GET /api/groups/{id}/members": {
    kind: "authorized",
    by: "org membership + org-scoped group load (404); roster read by design (#637)",
  },
  "GET /api/health": {
    kind: "exempt",
    reason:
      "unauthenticated liveness probe; returns only timestamp/build version/sha",
  },
  "GET /api/health/ready": {
    kind: "exempt",
    reason: "unauthenticated readiness probe; returns only db/redis booleans",
  },
  "GET /api/jobs": {
    kind: "authorized",
    by: "org filter + visibilityPredicate job; metadata/result redacted unless creator or job control (#692); include=target names only live, in-org objects under their own visibilityPredicate, after redaction (#1083)",
  },
  "GET /api/jobs/{id}": {
    kind: "authorized",
    by: "org + resource.read job (404); metadata/result redacted unless creator or job control (#692)",
  },
  "GET /api/organization/period-sets/{id}": {
    kind: "authorized",
    by: "caller's org; org-scoped load, else 404; any member reads (#1350)",
  },
  "GET /api/organization/period-sets/{id}/periods": {
    kind: "authorized",
    by: "caller's org; org-scoped load, else 404; any member reads (#1350)",
  },
  "GET /api/units": {
    kind: "authorized",
    by: "caller's org from getApplicationMetadata; any member reads its units (#1349)",
  },
  "GET /api/organization/period-sets": {
    kind: "authorized",
    by: "caller's org from getApplicationMetadata; any member reads its period sets (#1350)",
  },
  "GET /api/organization/ai-credentials": {
    kind: "authorized",
    by: "caller's org from getApplicationMetadata + class ai_credential.manage (#1181)",
  },
  "GET /api/organization/ai-models": {
    kind: "authorized",
    by: "caller's org from getApplicationMetadata; any member reads its AI model settings (#1179)",
  },
  "GET /api/organization/audit-log": {
    kind: "authorized",
    by: "org-scoped findPage + org.audit.read capability",
  },
  "GET /api/organization/current": {
    kind: "authorized",
    by: "caller resolved from JWT sub (getApplicationMetadata, self-heals #881) -> own active org membership only",
  },
  "GET /api/organization/invitations": {
    kind: "authorized",
    by: "SeatService.listInvitations: member.invite capability + org-scoped",
  },
  "GET /api/organization/members": {
    kind: "authorized",
    by: "org membership + org-scoped roster; roster read by design (#621)",
  },
  "GET /api/organization/memberships": {
    kind: "exempt",
    reason:
      "the caller's own memberships, resolved from the JWT sub; no id input",
  },
  "GET /api/organization/usage": {
    kind: "authorized",
    by: "caller resolved from JWT sub -> own active org's tier/balance (member-visible by design)",
  },
  "GET /api/organization/usage/ledger": {
    kind: "authorized",
    by: "org-scoped findPage; member-visible Settings usage by design",
  },
  "GET /api/policies": {
    kind: "authorized",
    by: "PolicyService gate (customRbac entitlement + member.role.assign) + org-scoped list",
  },
  "GET /api/policies/{id}": {
    kind: "authorized",
    by: "PolicyService gate (customRbac entitlement + member.role.assign) + org-scoped load (404)",
  },
  "GET /api/portal-map/tiles/message/{messageId}/{blockIndex}/{z}/{x}/{y}": {
    kind: "authorized",
    by: "message in org + PortalAccessService read on its portal via authorizeSource (404) (#692)",
  },
  "GET /api/portal-map/tiles/pin/{portalResultId}/{z}/{x}/{y}": {
    kind: "authorized",
    by: "pin in org + resource.read pin via authorizeSource (404) (#692); rows scoped to the pin's definer, who must be an active member (#640)",
  },
  "GET /api/portal-results": {
    kind: "authorized",
    by: "org filter + visibilityPredicate pin (#621); include=portal names only a readable portal (#694)",
  },
  "GET /api/portal-results/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read pin (404) (#621)",
  },
  "GET /api/portal-results/{id}/data": {
    kind: "authorized",
    by: "org scope + per-object resource.read pin (404); executes as the pin's definer, who must be an active member (#640)",
  },
  "GET /api/portal-results/{id}/exposure": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.share pin; counts run as the pin's execution (#1248)",
  },
  "GET /api/portal-results/{id}/viewer-sources": {
    kind: "authorized",
    by: "org scope + per-object resource.read pin (404); the caller's own candidates and choices only (#1248)",
  },

  "GET /api/portal-sql/handle/{handleId}": {
    kind: "authorized",
    by: "handle meta org === caller org, and _userId === caller when present (404) (#685); a pin's handle: resource.read pin + live definer (#640); a page past the saved rows re-runs as the handle's user, in the handle-pages bucket (#1267)",
  },
  "GET /api/portals": {
    kind: "authorized",
    by: "org filter + visibilityPredicate portal (per-user, #685)",
  },
  "GET /api/portals/{id}": {
    kind: "authorized",
    by: "PortalAccessService.load (org + resource.read portal, 404) (#685)",
  },
  "GET /api/portals/{id}/running-jobs": {
    kind: "authorized",
    by: "PortalAccessService.load (org + read portal) + org-scoped running jobs (id/type/status)",
  },
  "GET /api/profile": {
    kind: "exempt",
    reason:
      "the caller's own Auth0 profile + user row, resolved from the caller's own bearer token",
  },
  "GET /api/profile/release-notes": {
    kind: "exempt",
    reason:
      "the caller's own user row, resolved from the caller's own bearer token (#1128)",
  },
  "PUT /api/profile/release-notes-seen": {
    kind: "exempt",
    reason:
      "the caller's own user row, resolved from the caller's own bearer token (#1128)",
    locks: {
      none: "a per-user release-notes mark; no job reads or writes users",
    },
  },
  "POST /api/public/csp-report": {
    kind: "exempt",
    reason:
      "public: browsers send CSP violation reports without credentials; returns nothing, stores nothing, logs capped fields, 8 KiB body cap, rate-limited per IP (#1285)",
    locks: { none: "logs only; writes nothing" },
  },
  "POST /api/public/sso-discovery": {
    kind: "exempt",
    reason:
      "public: signing-in caller has no token; answers only an Auth0 connection name for an email domain, rate-limited per IP (#916)",
    locks: { none: "a read of deploy config; writes nothing" },
  },
  "GET /api/public/site-config": {
    kind: "exempt",
    reason:
      "public marketing config (public tiers, prices, contacts); no tenant data, mounted before jwtCheck",
  },
  "GET /api/search": {
    kind: "authorized",
    by: "org filter + visibilityPredicate per type, readable tags only (#1076)",
  },
  "GET /api/rbac/objects": {
    kind: "authorized",
    by: "customRbac entitlement + member.role.assign + org filter + visibilityPredicate per type",
  },
  "GET /api/roles": {
    kind: "authorized",
    by: "RoleService gate (customRbac entitlement + member.role.assign) + org-scoped list",
  },
  "GET /api/roles/{id}": {
    kind: "authorized",
    by: "RoleService gate (customRbac entitlement + member.role.assign) + org-scoped load (404)",
  },
  "GET /api/sse/jobs/{id}/events": {
    kind: "authorized",
    by: "getApplicationMetadata + same org + resource.read job (#685); result/custom events redacted unless creator or job control (#692)",
  },
  "GET /api/sse/portals/{portalId}/events": {
    kind: "authorized",
    by: "getApplicationMetadata + PortalAccessService.load (read; a turn also needs write); the turn runs as the caller (#685)",
  },
  "GET /api/sse/portals/{portalId}/stream": {
    kind: "authorized",
    by: "getApplicationMetadata + PortalAccessService.load (read; a turn also needs write); the turn runs as the caller (#685)",
  },
  "GET /api/stations": {
    kind: "authorized",
    by: "org filter + visibilityPredicate station (#621)",
  },
  "GET /api/stations/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.read station (404); unreadable attachments reduced to id/name (#674)",
  },
  "GET /api/toolpacks": {
    kind: "authorized",
    by: "requirePermission class resource.read toolpack + org-scoped custom rows; secrets never returned",
  },
  "GET /api/toolpacks/{id}": {
    kind: "authorized",
    by: "requirePermission class resource.read toolpack + findByIdScoped(id, org)",
  },
  "GET /api/webhook/handle/{handleId}": {
    kind: "exempt",
    reason:
      "no user JWT; Redis bearer token scoped to this handle, mode read, unexpired, and its org must own the handle",
  },
  "PATCH /api/column-definitions/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete column_definition",
    locks: { target: "columnDefinition" },
  },
  "PATCH /api/connector-entities/{connectorEntityId}/records/{recordId}": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it); record on it, else 404",
    locks: { target: "record" },
  },
  "PATCH /api/connector-entities/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write entity (#599, #685); not the connector's (#829: editing doesn't change its contents)",
    locks: { target: "connectorEntity" },
  },
  "PATCH /api/connector-instances/{connectorInstanceId}/layout-plan/{planId}": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load write (#685); a column definition the patch adds must be readable (#834)",
    locks: { target: "connectorInstance" },
  },
  "PATCH /api/connector-instances/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete connector_instance",
    locks: { target: "connectorInstance" },
  },
  "PATCH /api/connector-instances/{instanceId}/api-endpoints/{entityId}": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load (write) + entity on the instance (#685) + entity write via ObjectAccessService (#782)",
    locks: { target: "connectorEntity" },
  },
  "PATCH /api/curated-views/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete curated_view",
    locks: { none: "curated views; no job reads or writes them" },
  },
  "PATCH /api/entity-groups/{entityGroupId}/members/{memberId}": {
    kind: "authorized",
    by: "group in org + readable + write entity_group; member on the group (#685)",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "PATCH /api/entity-groups/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete entity_group",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "PATCH /api/entity-tags/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete tag",
    locks: { none: "tags; no job reads or writes them" },
  },
  "PATCH /api/field-mappings/{id}": {
    kind: "authorized",
    by: "loadReadableMapping (org + entity readable, else 404) + write on its entity (#829: mappings are parts of the entity)",
    locks: { target: "fieldMapping" },
  },
  "POST /api/units": {
    kind: "authorized",
    by: "caller's org + org.write, or the column_definition create rule (canCreate), since a column's unit picker adds units (#1349)",
    locks: { none: "org units; no job reads or writes them (#1349)" },
  },
  "POST /api/organization/period-sets": {
    kind: "authorized",
    by: "caller's org + org.write (#1350)",
    locks: {
      none: "org calendar settings; no job reads or writes them (#1350)",
    },
  },
  "POST /api/organization/ai-credentials": {
    kind: "authorized",
    by: "caller's org + ai_credential.manage + tier byoModelCredentials + BYO policy (#1181)",
    locks: { none: "org settings, no job scope (#1181)" },
  },
  "PATCH /api/units/{id}": {
    kind: "authorized",
    by: "caller's org + org.write; org-scoped load, else 404 (#1349)",
    locks: { none: "org units; no job reads or writes them (#1349)" },
  },
  "PATCH /api/organization/period-sets/{id}": {
    kind: "authorized",
    by: "caller's org + org.write; org-scoped load, else 404 (#1350)",
    locks: {
      none: "org calendar settings; no job reads or writes them (#1350)",
    },
  },
  "PUT /api/organization/ai-credentials/{id}": {
    kind: "authorized",
    by: "caller's org + ai_credential.manage; org-scoped load, else 404 (#1181)",
    locks: { none: "org settings, no job scope (#1181)" },
  },
  "PATCH /api/organization/ai-models": {
    kind: "authorized",
    by: "caller's org from getApplicationMetadata + class ai_model.write (#1179)",
    locks: { none: "org AI model settings; no job reads or writes them" },
  },
  "PATCH /api/organization/{id}": {
    kind: "authorized",
    by: "caller's org; rename only, needs org.write (#907; #1114 removed defaultStationId)",
    locks: { none: "org settings; no job reads or writes them" },
  },
  "PATCH /api/portal-results/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete pin (#621)",
    locks: { none: "pins; no scoped job writes them" },
  },
  "PUT /api/portal-results/{id}/definer": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + resource.publish pin (write for each viewer); a group target also needs membership, read group (404) and the caller-boundary check, under the group's shared principal lock (#1248)",
    locks: { none: "pins; no scoped job writes them" },
  },
  "PUT /api/portal-results/{id}/viewer-sources/{key}": {
    kind: "authorized",
    by: "org scope + per-object resource.read pin (404); writes only the caller's own choice, refused unless one of their candidates (#1248)",
    locks: { none: "a reader's view choice on a pin; no scoped job writes it" },
  },

  "PATCH /api/portals/{id}": {
    kind: "authorized",
    by: "PortalAccessService.load write/delete (#685)",
    locks: { none: "portals; no scoped job writes them" },
  },
  "PATCH /api/stations/{id}": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete station",
    locks: { none: "stations; no job reads or writes them" },
  },
  "PATCH /api/toolpacks/{id}": {
    kind: "authorized",
    by: "org scope + per-object resource.write/delete toolpack (#685)",
    locks: { none: "toolpacks; no job reads or writes them" },
  },
  "POST /api/billing/checkout": {
    kind: "authorized",
    by: "BillingService billing.manage",
    locks: { none: "billing; no job reads or writes it" },
  },
  "POST /api/billing/portal": {
    kind: "authorized",
    by: "BillingService billing.manage",
    locks: { none: "billing; no job reads or writes it" },
  },
  "POST /api/billing/sync": {
    kind: "authorized",
    by: "BillingService billing.manage",
    locks: { none: "billing; no job reads or writes it" },
  },
  "POST /api/column-definitions": {
    kind: "authorized",
    by: "class resource.write column_definition (owner/admin) (#685)",
    locks: { none: "a new column definition is mapped by no entity yet" },
  },
  "POST /api/connector-entities": {
    kind: "authorized",
    by: "instance in org + readable, else 404, + writable (#829: directory rule), owned create resource.write entity (#685)",
    locks: { target: "connectorInstance" },
  },
  "POST /api/connector-entities/keys-in-use": {
    kind: "authorized",
    by: "org scope (the caller's organization only) + the owned connector_instance create (assertCanCreate, #710); returns key, connector id and connector name only, never entity ids or records (#1480)",
    locks: { none: "read-only lookup; writes nothing" },
  },
  "POST /api/connector-entities/{connectorEntityId}/records": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it)",
    locks: { target: "record" },
  },
  "POST /api/connector-entities/{connectorEntityId}/records/import": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it)",
    locks: { target: "record" },
  },
  "POST /api/connector-entities/{connectorEntityId}/records/revalidate": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on the entity (#829: records are parts of it)",
    locks: { enqueues: "revalidation" },
  },
  "POST /api/connector-entities/{connectorEntityId}/tags": {
    kind: "authorized",
    by: "entity in org + readable + write entity; tag readable; assignment on the entity (#685)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "POST /api/connector-entities/{id}/rows-by-id": {
    kind: "authorized",
    by: "org scope + per-object resource.read entity (read-only)",
    locks: { none: "a read sent as POST; writes nothing" },
  },
  "POST /api/connector-instances": {
    kind: "authorized",
    by: "caller's org (body org refused) + owned create resource.write connector_instance (#685)",
    locks: { none: "a new connector; no job can hold it yet" },
  },
  "POST /api/connector-instances/preview-endpoint-page": {
    kind: "authorized",
    by: "owned create resource.write connector_instance (#685)",
    locks: { none: "an upstream preview; writes nothing" },
  },
  "POST /api/connector-instances/probe-endpoint-draft": {
    kind: "authorized",
    by: "owned create resource.write connector_instance (#685)",
    locks: { none: "an upstream probe; writes nothing" },
  },
  "POST /api/connector-instances/suggest-transform": {
    kind: "authorized",
    by: "owned create resource.write connector_instance (#685)",
    locks: { none: "a model suggestion; writes nothing" },
  },
  "POST /api/connector-instances/{connectorInstanceId}/layout-plan/interpret": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load write (#685)",
    locks: { target: "connectorInstance" },
  },
  "POST /api/connector-instances/{connectorInstanceId}/layout-plan/{planId}/commit":
    {
      kind: "authorized",
      by: "ConnectorInstanceAccessService.load write (#685)",
      locks: { enqueues: "layout_plan_commit" },
    },
  "POST /api/connector-instances/{id}/sync": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + per-object resource.write/delete connector_instance",
    locks: { enqueues: "connector_sync" },
  },
  "POST /api/connector-instances/{id}/test-connection": {
    kind: "authorized",
    by: "org scope + per-object resource.read connector_instance (no state change)",
    locks: { none: "an upstream connection check; writes nothing" },
  },
  "POST /api/connector-instances/{instanceId}/api-endpoints": {
    kind: "authorized",
    by: "ConnectorInstanceAccessService.load (read for GET, write for changes) + entity on the instance (#685); every column names an existing readable column definition, checked before any write (#834); it never creates one (#838)",
    locks: { target: "connectorInstance" },
  },
  "POST /api/connector-instances/{instanceId}/api-endpoints/{entityId}/discover-columns":
    {
      kind: "authorized",
      by: "ConnectorInstanceAccessService.load (write) + entity on the instance (#685) + entity read via ObjectAccessService (#782)",
      locks: { none: "an upstream column sample; writes nothing" },
    },
  "POST /api/connectors/google-sheets/authorize": {
    kind: "authorized",
    by: "reconnect needs ConnectorInstanceAccessService write (#685); a new connection needs the owned connector_instance create (assertCanCreate, #710)",
    locks: { none: "starts OAuth; writes no connector data" },
  },
  "POST /api/connectors/google-sheets/instances/{id}/select-sheet": {
    kind: "authorized",
    by: "resolveOwnedInstance \u2192 ConnectorInstanceAccessService write (#685)",
    locks: { target: "connectorInstance" },
  },
  "POST /api/connectors/microsoft-excel/authorize": {
    kind: "authorized",
    by: "reconnect needs ConnectorInstanceAccessService write (#685); a new connection needs the owned connector_instance create (assertCanCreate, #710)",
    locks: { none: "starts OAuth; writes no connector data" },
  },
  "POST /api/connectors/microsoft-excel/instances/{id}/select-workbook": {
    kind: "authorized",
    by: "resolveOwnedInstance \u2192 ConnectorInstanceAccessService write (#685)",
    locks: { target: "connectorInstance" },
  },
  "POST /api/curated-views": {
    kind: "authorized",
    by: "class resource.write curated_view (owner/admin) + its entity in org and readable, else 404 (#829)",
    locks: { none: "curated views; no job reads or writes them" },
  },
  "POST /api/curated-views/filter-sql/preview": {
    kind: "authorized",
    by: "entity in org and readable, else 404; write on curatedViewId (loadForVerb) or class resource.write curated_view; advancedViewFilters entitlement (#644)",
    locks: {
      none: "read-only: runs the draft filter in a read-only reader-role session",
    },
  },
  "POST /api/curated-views/filter-sql/suggest": {
    kind: "authorized",
    by: "entity in org and readable, else 404; write on curatedViewId (loadForVerb) or class resource.write curated_view; advancedViewFilters entitlement (#644)",
    locks: { none: "a model suggestion, dry-run read-only; writes nothing" },
  },
  "POST /api/curated-views/{id}/attach": {
    kind: "authorized",
    by: "loadWritableStation (org + read + write station) + view readable (StationAttachmentService)",
    locks: { none: "station attachments; no job reads or writes them" },
  },
  "POST /api/entity-groups": {
    kind: "authorized",
    by: "class resource.write entity_group (owner/admin) (#685)",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "POST /api/entity-groups/{entityGroupId}/members": {
    kind: "authorized",
    by: "group in org + readable + write entity_group; member on the group (#685); the member's entity in org and readable, else 404 (#829)",
    locks: { none: "entity groups; no job reads or writes them" },
  },
  "POST /api/entity-tags": {
    kind: "authorized",
    by: "class resource.write tag (owner/admin) (#685)",
    locks: { none: "tags; no job reads or writes them" },
  },
  "POST /api/field-mappings": {
    kind: "authorized",
    by: "entity in org + readable, else 404, + write on it (#829: mappings are parts of the entity), column definition in org",
    locks: { target: "fieldMapping" },
  },
  "POST /api/file-uploads/confirm": {
    kind: "authorized",
    by: "FileUploadAccessService.assertOwnUploads (#685)",
    locks: { none: "upload sessions; no scoped job reads them" },
  },
  "POST /api/file-uploads/parse": {
    kind: "authorized",
    by: "FileUploadAccessService.assertOwnUploads (#685)",
    locks: { none: "starts a file parse, which locks nothing" },
  },
  "POST /api/file-uploads/presign": {
    kind: "authorized",
    by: "creates uploads in the caller's org, owned by the caller",
    locks: { none: "upload sessions; no scoped job reads them" },
  },
  "POST /api/grants": {
    kind: "authorized",
    by: "GrantService: object in org + resource.share + granter boundary (#621)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "POST /api/groups": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "POST /api/jobs/{id}/cancel": {
    kind: "authorized",
    by: "org scope + creator, else class resource.delete job",
    locks: { none: "cancelling a job releases its lock" },
  },
  "POST /api/layout-plans/commit": {
    kind: "authorized",
    by: "source writable: own upload session (FileUploadAccessService) or ConnectorInstanceAccessService (#685); a new connection needs the owned connector_instance create (assertCanCreate, #710); the plan's column definitions readable (#834)",
    locks: { enqueues: "layout_plan_commit" },
  },
  "POST /api/layout-plans/interpret": {
    kind: "authorized",
    by: "source readable/writable: own upload session (FileUploadAccessService) or ConnectorInstanceAccessService (#685)",
    locks: { none: "a draft interpret; writes no connector" },
  },
  "POST /api/organization/invitations": {
    kind: "authorized",
    by: "SeatService member.invite, org-scoped",
    locks: { none: "membership; no job reads or writes it" },
  },
  "POST /api/organization/invitations/accept": {
    kind: "exempt",
    reason:
      "bearer invitation token (hashed, single use); the token is the authorization",
    locks: { none: "membership; no job reads or writes it" },
  },
  "POST /api/organization/invitations/{id}/resend": {
    kind: "authorized",
    by: "SeatService member.invite, org-scoped",
    locks: { none: "membership; no job reads or writes it" },
  },
  "POST /api/organization/invitations/{id}/revoke": {
    kind: "authorized",
    by: "SeatService member.invite, org-scoped",
    locks: { none: "membership; no job reads or writes it" },
  },
  "POST /api/organization/switch": {
    kind: "authorized",
    by: "the caller's own membership row only (ApplicationService.switchOrganization)",
    locks: { none: "the caller's active org; no job reads it" },
  },
  "POST /api/policies": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "POST /api/portal-results": {
    kind: "authorized",
    by: "owned create resource.write pin + source portal via PortalAccessService (#621, #685)",
    locks: { none: "pins; no scoped job writes them" },
  },
  "POST /api/portal-results/sources": {
    kind: "authorized",
    by: "owned create resource.write pin + read on the source via ObjectAccessService.readableInOrg (404) (#1389)",
    locks: { none: "pins; reads the source, writes no entity data" },
  },
  "POST /api/portal-results/{id}/definer/preview": {
    kind: "authorized",
    by: "org scope + read, else 404 (#713) + resource.publish pin (write for each viewer); a group target also needs membership, read group (404) and the caller-boundary check (#1248)",
    locks: { none: "read-only preview; writes nothing" },
  },

  "POST /api/portal-sql/widget-refresh": {
    kind: "authorized",
    by: "message's portal via PortalAccessService; SQL re-runs as the caller (#685)",
    locks: { none: "starts a query, which locks nothing" },
  },
  "POST /api/portals": {
    kind: "authorized",
    by: "station readable by the caller + owned create resource.write portal (#685)",
    locks: { none: "portals; no scoped job writes them" },
  },
  "POST /api/portals/{id}/turn/cancel": {
    kind: "authorized",
    by: "PortalAccessService.load write (#685, #1244)",
    locks: { none: "signals the running turn; writes no entity data" },
  },
  "POST /api/portals/{id}/messages": {
    kind: "authorized",
    by: "PortalAccessService.load write (#685); the portal's station in org + readable, else 404 STATION_NOT_FOUND (#699)",
    locks: { none: "runs the agent, whose write tools are lock-gated" },
  },
  "POST /api/roles": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "POST /api/stations": {
    kind: "authorized",
    by: "owned create resource.write station",
    locks: { none: "stations; no job reads or writes them" },
  },
  "POST /api/toolpacks": {
    kind: "authorized",
    by: "class resource.write toolpack, then the customToolpacks entitlement (#685)",
    locks: { none: "toolpacks; no job reads or writes them" },
  },
  "POST /api/toolpacks/{id}/refresh": {
    kind: "authorized",
    by: "org scope + per-object resource.write/delete toolpack (#685)",
    locks: { none: "toolpacks; no job reads or writes them" },
  },
  "POST /api/toolpacks/{id}/rotate-signing-secret": {
    kind: "authorized",
    by: "org scope + per-object resource.write/delete toolpack (#685)",
    locks: { none: "toolpacks; no job reads or writes them" },
  },
  "POST /api/webhook/handle/{sessionId}": {
    kind: "exempt",
    reason:
      "custom-tool runtime: scoped write token bound to the handle, fail-closed; the staged handle carries the token's user (#694)",
    locks: { none: "an inbound webhook; writes no connector data" },
  },
  "POST /api/webhooks/aws-marketplace": {
    kind: "exempt",
    reason:
      "public: SNS X.509 signature verified; the grant re-reads the entitlement from AWS",
    locks: { none: "billing webhook; no job reads or writes it" },
  },
  "POST /api/webhooks/ses": {
    kind: "exempt",
    reason:
      "SNS-signed provider callback: X.509 signature verified and the TopicArn must be the configured one (#1184)",
    locks: { none: "updates send status only" },
  },
  "POST /api/webhooks/stripe": {
    kind: "exempt",
    reason:
      "public: Stripe signature verified over the raw body (constructEvent)",
    locks: { none: "billing webhook; no job reads or writes it" },
  },
  "PUT /api/favorites/{type}/{id}": {
    kind: "authorized",
    by: "FavoriteService: org scope + per-object resource.read on the target, else its 404; writes only the caller's own favorite (#1072)",
    locks: {
      none: "favorites are the caller's own data; no job reads or writes them",
    },
  },
  "PUT /api/groups/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "PUT /api/groups/{id}/members": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "PUT /api/organization/members/{userId}/groups": {
    kind: "authorized",
    by: "GroupService gate + assertMembers",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "PUT /api/organization/members/{userId}/roles": {
    kind: "authorized",
    by: "SeatService member.role.assign",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "PUT /api/policies/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  "PUT /api/roles/{id}": {
    kind: "authorized",
    by: "Policy/Role/GroupService gate (customRbac entitlement + member.role.assign) + org-scoped load; policyIds via RbacPolicyRefsService (#681)",
    locks: { none: "RBAC; no job reads or writes it" },
  },
  // #1070: tag assignments on stations, pins, connectors and views.
  "GET /api/stations/{stationId}/tags": {
    kind: "authorized",
    by: "station in org + readable, else 404; only tags the caller may read (#1070)",
  },
  "POST /api/stations/{stationId}/tags": {
    kind: "authorized",
    by: "station in org + readable, else 404; write station, else 403; tag readable in org, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "DELETE /api/stations/{stationId}/tags/{assignmentId}": {
    kind: "authorized",
    by: "station in org + readable, else 404; write station, else 403; assignment on the station, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "GET /api/portal-results/{portalResultId}/tags": {
    kind: "authorized",
    by: "pin in org + readable, else 404; only tags the caller may read (#1070)",
  },
  "POST /api/portal-results/{portalResultId}/tags": {
    kind: "authorized",
    by: "pin in org + readable, else 404; write pin, else 403; tag readable in org, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "DELETE /api/portal-results/{portalResultId}/tags/{assignmentId}": {
    kind: "authorized",
    by: "pin in org + readable, else 404; write pin, else 403; assignment on the pin, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "GET /api/connector-instances/{connectorInstanceId}/tags": {
    kind: "authorized",
    by: "connector instance in org + readable, else 404; only tags the caller may read (#1070)",
  },
  "POST /api/connector-instances/{connectorInstanceId}/tags": {
    kind: "authorized",
    by: "connector instance in org + readable, else 404; write connector instance, else 403; tag readable in org, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "DELETE /api/connector-instances/{connectorInstanceId}/tags/{assignmentId}": {
    kind: "authorized",
    by: "connector instance in org + readable, else 404; write connector instance, else 403; assignment on the connector instance, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "GET /api/curated-views/{curatedViewId}/tags": {
    kind: "authorized",
    by: "curated view in org + readable, else 404; only tags the caller may read (#1070)",
  },
  "POST /api/curated-views/{curatedViewId}/tags": {
    kind: "authorized",
    by: "curated view in org + readable, else 404; write curated view, else 403; tag readable in org, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
  "DELETE /api/curated-views/{curatedViewId}/tags/{assignmentId}": {
    kind: "authorized",
    by: "curated view in org + readable, else 404; write curated view, else 403; assignment on the curated view, else 404 (#1070)",
    locks: { none: "tag assignments; no job reads or writes them" },
  },
};
