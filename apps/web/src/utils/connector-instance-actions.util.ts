import type { ObjectCapabilities } from "@portalai/core/contracts";
import type { ActionGate } from "@portalai/core/ui";

import { decideActionGate } from "./action-gate.util";
import { TYPE_INACTIVE_REASON } from "./connector-type.util";

/** The connector's own Write flag is off: state, not permission (#689). */
export const WRITES_DISABLED_REASON = "Writes are disabled on this connector";

export interface ConnectorInstanceActionGateInput {
  /** The instance's `capabilities` from its GET payload. */
  capabilities: ObjectCapabilities;
  /** `canOnResource("entity", "create")` (#708): entity create is an owned
   *  create under a readable instance, not an instance write. */
  canCreateEntity: boolean;
  /** `enabledCapabilityFlags.write`: the connector-level write switch. */
  isWriteEnabled: boolean;
  /** #1276: the install offers this connector's type
   *  (`isConnectorTypeActive`). */
  isTypeActive: boolean;
  /** The running-job lock reason, or null when unlocked. */
  lockedReason: string | null;
}

export interface ConnectorInstanceActionGates {
  edit: ActionGate;
  sync: ActionGate;
  reconnect: ActionGate;
  editLayoutPlan: ActionGate;
  delete: ActionGate;
  createEntity: ActionGate;
  /** Whether the Write/Sync/Push flags render as controls (else read-only). */
  canEditFlags: boolean;
}

/**
 * #689: the connector-instance page's gates, from the same checks its
 * routes enforce — instance `resource.write` for edit/sync/reconnect/plan
 * (and the flags), `resource.delete` for delete, and an owned entity create
 * plus instance write (#829).
 * The running-job lock blocks everything that writes the instance's data;
 * reconnect only replaces credentials, so the server doesn't lock it.
 * #1276: a type the install doesn't offer pauses every change but delete,
 * after permission (a non-writer still sees nothing) and before the lock.
 */
export function connectorInstanceActionGates({
  capabilities,
  canCreateEntity,
  isWriteEnabled,
  isTypeActive,
  lockedReason,
}: ConnectorInstanceActionGateInput): ConnectorInstanceActionGates {
  const typeReason = isTypeActive ? null : TYPE_INACTIVE_REASON;
  const write = (blocked: string | null) =>
    decideActionGate({ allowed: capabilities.write, blocked });
  return {
    edit: write(typeReason ?? lockedReason),
    sync: write(typeReason ?? lockedReason),
    reconnect: write(typeReason),
    editLayoutPlan: write(typeReason ?? lockedReason),
    delete: decideActionGate({
      allowed: capabilities.delete,
      blocked: lockedReason,
    }),
    // #829: an entity is a child of the instance; creating one needs write
    // on the instance as well as the create rule.
    createEntity: decideActionGate({
      allowed: canCreateEntity && capabilities.write,
      blocked:
        typeReason ?? (!isWriteEnabled ? WRITES_DISABLED_REASON : lockedReason),
    }),
    canEditFlags: capabilities.write && isTypeActive,
  };
}

/**
 * An endpoint card's Test: the route checks read on the entity as well as
 * the connector, and (#1276) refuses a type the install doesn't offer.
 */
export function endpointTestGate({
  canReadEntity,
  isTypeActive,
}: {
  canReadEntity: boolean;
  isTypeActive: boolean;
}): ActionGate {
  return decideActionGate({
    allowed: canReadEntity,
    blocked: isTypeActive ? null : TYPE_INACTIVE_REASON,
  });
}
