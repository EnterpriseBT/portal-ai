/**
 * #689: the entity page's action gates, mirroring each route's checks —
 * permission (the entity's own; #829: records are parts of it), then the
 * connector's write flag where the route asserts it, then the running-job
 * lock, then the action's own pending state.
 */
import { WRITES_DISABLED_REASON } from "../utils/connector-instance-actions.util";
import { TYPE_INACTIVE_REASON } from "../utils/connector-type.util";
import {
  entityDetailActionGates,
  entityRecordActionGates,
  fieldMappingRowGates,
  type EntityDetailActionGateInput,
  type EntityRecordActionGateInput,
} from "../utils/entity-actions.util";

const LOCK = "Sync is running on this connector — try again when it finishes.";

const base: EntityDetailActionGateInput = {
  capabilities: { read: true, write: true, delete: true },
  isWriteEnabled: true,
  isTypeActive: true,
  lockedReason: null,
  isUpdating: false,
  isDeleting: false,
  isClearingRecords: false,
  isRevalidating: false,
};

describe("entityDetailActionGates", () => {
  // #1304: bulk delete/edit follow a record edit: entity write, the write
  // flag, then the lock.
  it("gates bulk record actions as a record edit", () => {
    expect(entityDetailActionGates(base).bulkRecords).toEqual({
      kind: "allow",
    });
    expect(
      entityDetailActionGates({ ...base, isWriteEnabled: false }).bulkRecords
        .kind
    ).toBe("disable");
    expect(
      entityDetailActionGates({ ...base, lockedReason: "Locked" }).bulkRecords
    ).toEqual({ kind: "disable", reason: "Locked" });
    expect(
      entityDetailActionGates({
        ...base,
        capabilities: { read: true, write: false, delete: false },
      }).bulkRecords.kind
    ).toBe("hide");
  });

  // #1389: pinning only reads, so no lock or write flag blocks it.
  it("gates Pin on creating pins alone, even while locked", () => {
    expect(entityDetailActionGates(base).pin).toEqual({ kind: "hide" });
    const locked = {
      ...base,
      canCreatePin: true,
      isWriteEnabled: false,
      lockedReason: "Sync is running on this connector.",
    };
    expect(entityDetailActionGates(locked).pin).toEqual({ kind: "allow" });
    expect(entityDetailActionGates({ ...locked, isPinning: true }).pin).toEqual(
      { kind: "disable", reason: "Pinning…" }
    );
  });

  it("allows everything for a writer on an idle, write-enabled connector", () => {
    const g = entityDetailActionGates(base);
    for (const gate of [
      g.edit,
      g.delete,
      g.createRecord,
      g.clearRecords,
      g.revalidate,
    ]) {
      expect(gate).toEqual({ kind: "allow" });
    }
  });

  it("hides entity Edit without write on the entity", () => {
    const g = entityDetailActionGates({
      ...base,
      capabilities: { read: true, write: false, delete: true },
    });
    expect(g.edit).toEqual({ kind: "hide" });
    expect(g.delete).toEqual({ kind: "allow" });
  });

  it("hides entity Delete without delete on the entity", () => {
    const g = entityDetailActionGates({
      ...base,
      capabilities: { read: true, write: true, delete: false },
    });
    expect(g.delete).toEqual({ kind: "hide" });
  });

  it("#829: every record action follows the entity's write", () => {
    const g = entityDetailActionGates({
      ...base,
      capabilities: { read: true, write: false, delete: true },
    });
    expect(g.createRecord).toEqual({ kind: "hide" });
    expect(g.clearRecords).toEqual({ kind: "hide" });
    expect(g.revalidate).toEqual({ kind: "hide" });
  });

  it("disables the flag-checked actions when the connector's writes are off", () => {
    const g = entityDetailActionGates({ ...base, isWriteEnabled: false });
    const disabled = { kind: "disable", reason: WRITES_DISABLED_REASON };
    expect(g.edit).toEqual(disabled);
    expect(g.createRecord).toEqual(disabled);
    expect(g.clearRecords).toEqual(disabled);
    // The delete route checks the flag (validateDelete); revalidate doesn't.
    expect(g.delete).toEqual(disabled);
    expect(g.revalidate).toEqual({ kind: "allow" });
  });

  it("disables every locked action with the job reason", () => {
    const g = entityDetailActionGates({ ...base, lockedReason: LOCK });
    for (const gate of [
      g.edit,
      g.delete,
      g.createRecord,
      g.clearRecords,
      g.revalidate,
    ]) {
      expect(gate).toEqual({ kind: "disable", reason: LOCK });
    }
  });

  it("names a pending action's own state", () => {
    const g = entityDetailActionGates({
      ...base,
      isUpdating: true,
      isDeleting: true,
      isClearingRecords: true,
      isRevalidating: true,
    });
    expect(g.edit).toEqual({ kind: "disable", reason: "Saving…" });
    expect(g.delete).toEqual({ kind: "disable", reason: "Deleting…" });
    expect(g.clearRecords).toEqual({
      kind: "disable",
      reason: "Deleting records…",
    });
    expect(g.revalidate).toEqual({ kind: "disable", reason: "Re-validating…" });
  });

  it("puts permission before the flag, and the flag before the lock", () => {
    expect(
      entityDetailActionGates({
        ...base,
        capabilities: { read: true, write: false, delete: false },
        isWriteEnabled: false,
        lockedReason: LOCK,
      }).edit
    ).toEqual({ kind: "hide" });
    expect(
      entityDetailActionGates({
        ...base,
        isWriteEnabled: false,
        lockedReason: LOCK,
      }).edit
    ).toEqual({ kind: "disable", reason: WRITES_DISABLED_REASON });
  });
});

// #1276: the type's reason is the more lasting one, so it beats the flag's.
describe("gates on a type the install doesn't offer (#1276)", () => {
  it("names the type, not the write flag, on every write-checked action", () => {
    const e = entityDetailActionGates({
      ...base,
      isTypeActive: false,
      isWriteEnabled: false,
    });
    for (const gate of [e.edit, e.delete, e.createRecord, e.clearRecords]) {
      expect(gate).toEqual({ kind: "disable", reason: TYPE_INACTIVE_REASON });
    }
    expect(e.revalidate).toEqual({ kind: "allow" });

    const r = entityRecordActionGates({
      capabilities: { read: true, write: true, delete: true },
      canRevalidate: true,
      isWriteEnabled: false,
      isTypeActive: false,
      lockedReason: null,
      isUpdating: false,
      isDeleting: false,
      isRevalidating: false,
    });
    expect(r.edit).toEqual({ kind: "disable", reason: TYPE_INACTIVE_REASON });
    expect(r.delete).toEqual({ kind: "disable", reason: TYPE_INACTIVE_REASON });

    const fm = fieldMappingRowGates({
      capabilities: { read: true, write: true, delete: true },
      isWriteEnabled: false,
      isTypeActive: false,
      lockedReason: LOCK,
    });
    expect(fm).toEqual({
      edit: { kind: "disable", reason: TYPE_INACTIVE_REASON },
      delete: { kind: "disable", reason: TYPE_INACTIVE_REASON },
    });
  });

  it("still hides a field mapping row's actions from a non-writer", () => {
    expect(
      fieldMappingRowGates({
        capabilities: { read: true, write: false, delete: false },
        isWriteEnabled: true,
        isTypeActive: false,
      })
    ).toEqual({ edit: { kind: "hide" }, delete: { kind: "hide" } });
  });
});

describe("entityRecordActionGates", () => {
  const recordBase: EntityRecordActionGateInput = {
    capabilities: { read: true, write: true, delete: true },
    canRevalidate: true,
    isWriteEnabled: true,
    isTypeActive: true,
    lockedReason: null,
    isUpdating: false,
    isDeleting: false,
    isRevalidating: false,
  };

  it("allows Edit, Delete and Re-validate for a writer", () => {
    const g = entityRecordActionGates(recordBase);
    expect(g.edit).toEqual({ kind: "allow" });
    expect(g.delete).toEqual({ kind: "allow" });
    expect(g.revalidate).toEqual({ kind: "allow" });
  });

  it("hides Edit/Delete from the record's capabilities and Re-validate from the class write", () => {
    const g = entityRecordActionGates({
      ...recordBase,
      capabilities: { read: true, write: false, delete: false },
      canRevalidate: false,
    });
    expect(g.edit).toEqual({ kind: "hide" });
    expect(g.delete).toEqual({ kind: "hide" });
    expect(g.revalidate).toEqual({ kind: "hide" });
  });

  it("disables Edit and Delete (both routes check the flag) but not Re-validate when writes are off", () => {
    const g = entityRecordActionGates({ ...recordBase, isWriteEnabled: false });
    const disabled = { kind: "disable", reason: WRITES_DISABLED_REASON };
    expect(g.edit).toEqual(disabled);
    expect(g.delete).toEqual(disabled);
    expect(g.revalidate).toEqual({ kind: "allow" });
  });

  it("disables all three with the lock reason, then names pending state", () => {
    const locked = entityRecordActionGates({
      ...recordBase,
      lockedReason: LOCK,
    });
    for (const gate of [locked.edit, locked.delete, locked.revalidate]) {
      expect(gate).toEqual({ kind: "disable", reason: LOCK });
    }
    const pending = entityRecordActionGates({
      ...recordBase,
      isUpdating: true,
      isDeleting: true,
      isRevalidating: true,
    });
    expect(pending.edit).toEqual({
      kind: "disable",
      reason: "Saving changes…",
    });
    expect(pending.delete).toEqual({ kind: "disable", reason: "Deleting…" });
    expect(pending.revalidate).toEqual({
      kind: "disable",
      reason: "Re-validating…",
    });
  });
});

describe("fieldMappingRowGates", () => {
  it("#769: disables Edit and Delete while a job holds the mapping's entity", () => {
    expect(
      fieldMappingRowGates({
        capabilities: { read: true, write: true, delete: true },
        isWriteEnabled: true,
        lockedReason: LOCK,
      })
    ).toEqual({
      edit: { kind: "disable", reason: LOCK },
      delete: { kind: "disable", reason: LOCK },
    });
  });

  it("allows Edit and Delete from the row's capabilities", () => {
    expect(
      fieldMappingRowGates({
        capabilities: { read: true, write: true, delete: true },
        isWriteEnabled: true,
      })
    ).toEqual({ edit: { kind: "allow" }, delete: { kind: "allow" } });
  });

  it("hides what the caller can't do on the row", () => {
    expect(
      fieldMappingRowGates({
        capabilities: { read: true, write: false, delete: false },
        isWriteEnabled: true,
      })
    ).toEqual({ edit: { kind: "hide" }, delete: { kind: "hide" } });
  });

  it("disables both when the connector's writes are off (both routes check it)", () => {
    const disabled = { kind: "disable", reason: WRITES_DISABLED_REASON };
    expect(
      fieldMappingRowGates({
        capabilities: { read: true, write: true, delete: true },
        isWriteEnabled: false,
      })
    ).toEqual({ edit: disabled, delete: disabled });
  });
});
