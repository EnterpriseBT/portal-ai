import { ApiError } from "../../services/http.service.js";
import type { RbacAuditContext } from "../../services/policy.service.js";

/**
 * Shared helpers for the `rbac_management` toolpack (#629 slice 3) — the
 * agent-facing companion to the RBAC admin UI (`AccessAuthoring` + `ShareDialog`).
 * Each tool is a thin wrapper: validate → call the matching RBAC service with the
 * caller's `PermissionContext` → return the view. The services **self-gate**
 * (entitlement + `member.role.assign` capability + statement boundary), so the
 * tools carry no permission check of their own (per #629 spec decision 4).
 */

/**
 * Audit context stamped on every agent-initiated RBAC mutation. There is no HTTP
 * request behind a tool call, so `sourceIp` is null and `userAgent` marks the
 * change as agent-initiated — the audit trail then distinguishes an RBAC edit the
 * agent made on the user's behalf from one made in the UI.
 */
export const AGENT_AUDIT = {
  sourceIp: null,
  userAgent: "portal-agent",
} as const;

/**
 * #641: `AGENT_AUDIT` for a create, carrying the portal session the new row
 * records as provenance. It never affects ownership: the row's `createdBy`
 * is the caller.
 */
export function agentAudit(portalId: string | null): RbacAuditContext {
  return { ...AGENT_AUDIT, sourcePortalId: portalId };
}

/**
 * Run an RBAC service call for a tool. A **403** (the service's own permission
 * gate — insufficient capability, missing entitlement, or a boundary violation)
 * is **re-thrown** so the per-caller tool-authorization gate
 * (`wrapWithPermissionGate`) converts it to the typed `TOOL_PERMISSION_DENIED`
 * refusal the agent relays. Any other failure (404 not-found, 409 conflict,
 * invalid input) is returned as a relayable `{ error }` tool result instead of a
 * throw, so the agent can explain it without crashing the turn. An `ApiError`
 * also carries its `code` (#847), so the agent can tell an already-pending
 * invitation (show it) from a full seat count (stop). A 5xx is relayed as a
 * bare "Internal server error": its message and code are the server's.
 */
export async function runRbac<T>(
  fn: () => Promise<T>
): Promise<T | { error: string; code?: string }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) throw err;
    // A 5xx is the server's failure, not a refusal: its text and code never
    // reach the model or the stored conversation (#687's rule for clients).
    if (err instanceof ApiError && (err.status ?? 500) >= 500) {
      return { error: "Internal server error" };
    }
    if (err instanceof ApiError) return { error: err.message, code: err.code };
    return {
      error: err instanceof Error ? err.message : "RBAC operation failed",
    };
  }
}

/**
 * How a change card names the whole team as a share's grantee: "Shared view X
 * with the team". A share's role principal is always the team (#1156).
 */
export const TEAM_TARGET = { entity: "the team" } as const;

/**
 * #1156: the standard result for a create, update or delete of a named
 * control-plane object, which the portal renders as a `mutation-result` card.
 * Roles, policies and groups have no detail page, so the item carries no ref.
 * The saved object stays in the result under its entity's name (`role`,
 * `policy`, `group`), as before the card, since the agent's next call may
 * need it (a role's slug for member_set_roles); a delete keeps its `id`.
 */
export function objectMutationResult<
  T extends { id: string; name?: string | null },
>(operation: "created" | "updated" | "deleted", entity: string, object: T) {
  const card = {
    success: true as const,
    operation,
    entity,
    items: [{ entityId: object.id, label: object.name || object.id }],
  };
  return operation === "deleted"
    ? { ...card, id: object.id }
    : { ...card, [entity]: object };
}
