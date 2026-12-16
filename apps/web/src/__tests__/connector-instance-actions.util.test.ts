/**
 * #689: the connector-instance page's action gates, decided from the
 * instance's own `capabilities`, the class-level entity create, the
 * connector's write flag and the running-job lock.
 */
import {
  connectorInstanceActionGates,
  endpointTestGate,
  WRITES_DISABLED_REASON,
} from "../utils/connector-instance-actions.util";
import { TYPE_INACTIVE_REASON } from "../utils/connector-type.util";

const caps = (write: boolean, del: boolean) => ({
  read: true,
  write,
  delete: del,
});

const base = {
  capabilities: caps(true, true),
  canCreateEntity: true,
  isWriteEnabled: true,
  isTypeActive: true,
  lockedReason: null,
};

describe("connectorInstanceActionGates", () => {
  it("allows everything for a writer on an unlocked, write-enabled connector", () => {
    const g = connectorInstanceActionGates(base);
    expect(g.edit).toEqual({ kind: "allow" });
    expect(g.sync).toEqual({ kind: "allow" });
    expect(g.reconnect).toEqual({ kind: "allow" });
    expect(g.editLayoutPlan).toEqual({ kind: "allow" });
    expect(g.delete).toEqual({ kind: "allow" });
    expect(g.createEntity).toEqual({ kind: "allow" });
    expect(g.canEditFlags).toBe(true);
  });

  it("hides write actions and makes the flags read-only without write", () => {
    const g = connectorInstanceActionGates({
      ...base,
      capabilities: caps(false, true),
    });
    for (const gate of [g.edit, g.sync, g.reconnect, g.editLayoutPlan]) {
      expect(gate).toEqual({ kind: "hide" });
    }
    expect(g.delete).toEqual({ kind: "allow" });
    expect(g.canEditFlags).toBe(false);
  });

  it("hides Delete without delete", () => {
    const g = connectorInstanceActionGates({
      ...base,
      capabilities: caps(true, false),
    });
    expect(g.delete).toEqual({ kind: "hide" });
    expect(g.edit).toEqual({ kind: "allow" });
  });

  it("disables every permitted action with the lock reason while a job runs", () => {
    const reason =
      "Sync is running on this connector — try again when it finishes.";
    const g = connectorInstanceActionGates({ ...base, lockedReason: reason });
    for (const gate of [
      g.edit,
      g.sync,
      g.editLayoutPlan,
      g.delete,
      g.createEntity,
    ]) {
      expect(gate).toEqual({ kind: "disable", reason });
    }
  });

  it("still hides an unpermitted action while locked (permission outranks state)", () => {
    const g = connectorInstanceActionGates({
      ...base,
      capabilities: caps(false, false),
      lockedReason: "Sync is running",
    });
    expect(g.edit).toEqual({ kind: "hide" });
    expect(g.delete).toEqual({ kind: "hide" });
  });

  it("gates Create Entity on the create rule and write on the instance (#829)", () => {
    expect(
      connectorInstanceActionGates({ ...base, canCreateEntity: false })
        .createEntity
    ).toEqual({ kind: "hide" });
    // A new entity is a child of the instance: read alone isn't enough.
    expect(
      connectorInstanceActionGates({
        ...base,
        capabilities: caps(false, false),
      }).createEntity
    ).toEqual({ kind: "hide" });
  });

  it("disables Create Entity when the connector's write flag is off", () => {
    const g = connectorInstanceActionGates({ ...base, isWriteEnabled: false });
    expect(g.createEntity).toEqual({
      kind: "disable",
      reason: WRITES_DISABLED_REASON,
    });
  });

  it("does not lock Reconnect (re-authorizing doesn't touch the locked data)", () => {
    const g = connectorInstanceActionGates({
      ...base,
      lockedReason: "Sync is running",
    });
    expect(g.reconnect).toEqual({ kind: "allow" });
  });

  // #1276: a type the install doesn't offer pauses everything but delete.
  it("disables every change with the type's reason on an inactive type, and keeps Delete", () => {
    const g = connectorInstanceActionGates({
      ...base,
      isTypeActive: false,
      lockedReason: "Sync is running",
    });
    for (const gate of [
      g.edit,
      g.sync,
      g.reconnect,
      g.editLayoutPlan,
      g.createEntity,
    ]) {
      expect(gate).toEqual({ kind: "disable", reason: TYPE_INACTIVE_REASON });
    }
    expect(g.canEditFlags).toBe(false);
    expect(g.delete).toEqual({ kind: "disable", reason: "Sync is running" });
  });

  it("still hides write actions from a non-writer on an inactive type", () => {
    const g = connectorInstanceActionGates({
      ...base,
      capabilities: caps(false, true),
      isTypeActive: false,
    });
    for (const gate of [g.edit, g.sync, g.reconnect, g.editLayoutPlan]) {
      expect(gate).toEqual({ kind: "hide" });
    }
    expect(g.delete).toEqual({ kind: "allow" });
  });
});

// #1276: an endpoint card's Test on a type the install doesn't offer.
describe("endpointTestGate", () => {
  it("allows Test to an entity reader on an offered type", () => {
    expect(
      endpointTestGate({ canReadEntity: true, isTypeActive: true })
    ).toEqual({ kind: "allow" });
  });

  it("disables Test with the type's reason on an inactive type", () => {
    expect(
      endpointTestGate({ canReadEntity: true, isTypeActive: false })
    ).toEqual({ kind: "disable", reason: TYPE_INACTIVE_REASON });
  });

  it("hides Test from a caller who can't read the entity", () => {
    expect(
      endpointTestGate({ canReadEntity: false, isTypeActive: false })
    ).toEqual({ kind: "hide" });
  });
});
