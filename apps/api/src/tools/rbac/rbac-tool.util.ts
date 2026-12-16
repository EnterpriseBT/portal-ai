import { ApiError } from "../../services/http.service.js";
import { toolFailure, type ToolFailure } from "../tool-error.util.js";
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
 * Run an RBAC service call for a tool (`tool` is its slug, for the log). A **403** (the service's own permission
 * gate — insufficient capability, missing entitlement, or a boundary violation)
 * is **re-thrown** so the per-caller tool-authorization gate
 * (`wrapWithPermissionGate`) converts it to the typed `TOOL_PERMISSION_DENIED`
 * refusal the agent relays. Any other failure (404 not-found, 409 conflict,
 * invalid input) is returned as a relayable `{ error, code }` tool result
 * instead of a throw, so the agent can explain it without crashing the turn;
 * the code (#847) lets it tell an already-pending invitation (show it) from a
 * full seat count (stop). A 5xx or any unexpected error is the server's
 * failure: `toolFailure` logs it and answers generically, so its text (a raw
 * SQL statement, #1161) never reaches the model or the stored conversation.
 */
export async function runRbac<T>(
  tool: string,
  fn: () => Promise<T>
): Promise<T | ToolFailure> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) throw err;
    return toolFailure(err, {
      tool,
      fallback: "The access operation failed.",
    });
  }
}

/**
 * How a change card names the whole team as a share's grantee: "Shared view X
 * with the team". The base member role's principal is the team (#1156);
 * another role is named as itself (#845).
 */
export const TEAM_TARGET = { entity: "the team" } as const;

/**
 * #845: how a share card names its grantee, from the share's own row: the
 * team (the base member role), or a member, group or role by its label.
 * `grant_share` and `curated_view_share` both use it.
 */
export function shareTarget(
  organizationId: string,
  row: { principalType: string; principalId: string; principalLabel: string }
): { entity: string; label?: string } {
  if (
    row.principalType === "role" &&
    row.principalId === `sysrole:${organizationId}:member`
  ) {
    return { ...TEAM_TARGET };
  }
  return {
    entity: row.principalType === "user" ? "member" : row.principalType,
    label: row.principalLabel,
  };
}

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
