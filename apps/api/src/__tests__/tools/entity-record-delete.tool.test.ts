/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockAssertStationScope = jest.fn<any>().mockResolvedValue(undefined);
const mockAssertWriteCapability = jest.fn<any>().mockResolvedValue(undefined);
const mockFindRecordById = jest
  .fn<any>()
  .mockResolvedValue({ id: "rec-1", connectorEntityId: "ce-1" });
const mockSoftDeleteMany = jest.fn<any>().mockResolvedValue(1);
const mockMarkWideDeleted = jest.fn<any>().mockResolvedValue(undefined);
const mockInvalidateCount = jest.fn<any>().mockResolvedValue(undefined);
const mockTransaction = jest
  .fn<(fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>>()
  .mockImplementation((fn) => fn("mock-tx"));

jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  assertStationScope: mockAssertStationScope,
  assertWriteCapability: mockAssertWriteCapability,
}));
const mockFindEntityById = jest
  .fn<any>()
  .mockResolvedValue({ id: "ce-1", key: "customers", label: "My Entity" });

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      entityRecords: {
        findById: mockFindRecordById,
        softDeleteMany: mockSoftDeleteMany,
      },
      connectorEntities: { findById: mockFindEntityById },
      wideTable: { markDeletedByEntityRecordIds: mockMarkWideDeleted },
    },
  },
}));
jest.unstable_mockModule("../../services/entity-record-count.cache.js", () => ({
  EntityRecordCountCache: { invalidate: mockInvalidateCount },
}));

jest.unstable_mockModule("../../db/repositories/base.repository.js", () => ({
  Repository: { transaction: mockTransaction },
}));

const { EntityRecordDeleteTool } =
  await import("../../tools/entity-record-delete.tool.js");

beforeEach(() => {
  jest.clearAllMocks();
});

type ItemInput = { connectorEntityId: string; entityRecordId: string };
const exec = (input: { items: ItemInput[] }) =>
  new EntityRecordDeleteTool().build("station-1", "user-1").execute!(input, {
    toolCallId: "t",
    messages: [],
    abortSignal: new AbortController().signal,
  });

describe("EntityRecordDeleteTool", () => {
  // #1232 walk: the tool soft-deleted `entity_records` but left the wide row
  // live, so a deleted record stayed in every query, chart and map (the REST
  // route marks it, #450). Each entity's wide rows are marked in the same
  // transaction, and its count cache is cleared.
  it("marks each entity's wide rows deleted in the same transaction", async () => {
    mockFindRecordById
      .mockResolvedValueOnce({ id: "rec-1", connectorEntityId: "ce-1" })
      .mockResolvedValueOnce({ id: "rec-2", connectorEntityId: "ce-2" })
      .mockResolvedValueOnce({ id: "rec-3", connectorEntityId: "ce-1" });

    const result: any = await exec({
      items: [
        { connectorEntityId: "ce-1", entityRecordId: "rec-1" },
        { connectorEntityId: "ce-2", entityRecordId: "rec-2" },
        { connectorEntityId: "ce-1", entityRecordId: "rec-3" },
      ],
    });

    expect(result.success).toBe(true);
    const stamp = mockSoftDeleteMany.mock.calls[0][3];
    expect(typeof stamp).toBe("number");
    // The wide rows take the records' own stamp, as the entity-wide mark does.
    expect(mockMarkWideDeleted.mock.calls).toEqual([
      ["ce-1", ["rec-1", "rec-3"], stamp, "mock-tx"],
      ["ce-2", ["rec-2"], stamp, "mock-tx"],
    ]);
    expect(mockInvalidateCount.mock.calls).toEqual([["ce-1"], ["ce-2"]]);
  });

  it("clears the count cache after the transaction commits", async () => {
    const commit = jest.fn();
    mockTransaction.mockImplementationOnce(async (fn) => {
      const out = await fn("mock-tx");
      commit();
      return out;
    });
    await exec({
      items: [{ connectorEntityId: "ce-1", entityRecordId: "rec-1" }],
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(mockInvalidateCount.mock.invocationCallOrder[0]).toBeGreaterThan(
      commit.mock.invocationCallOrder[0]
    );
  });

  it("marks no wide row when the record soft-delete fails", async () => {
    mockSoftDeleteMany.mockRejectedValueOnce(new Error("db down"));
    const result: any = await exec({
      items: [{ connectorEntityId: "ce-1", entityRecordId: "rec-1" }],
    });
    expect(result.success).not.toBe(true);
    expect(mockMarkWideDeleted).not.toHaveBeenCalled();
    expect(mockInvalidateCount).not.toHaveBeenCalled();
  });

  it("single-item regression — soft-deletes the record", async () => {
    const result: any = await exec({
      items: [{ connectorEntityId: "ce-1", entityRecordId: "rec-1" }],
    });
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].entityId).toBe("rec-1");
    expect(mockSoftDeleteMany).toHaveBeenCalledWith(
      ["rec-1"],
      "user-1",
      "mock-tx",
      expect.any(Number)
    );
  });

  it("bulk delete — 3 items soft-deleted via softDeleteMany", async () => {
    mockFindRecordById
      .mockResolvedValueOnce({ id: "rec-1", connectorEntityId: "ce-1" })
      .mockResolvedValueOnce({ id: "rec-2", connectorEntityId: "ce-1" })
      .mockResolvedValueOnce({ id: "rec-3", connectorEntityId: "ce-1" });
    mockSoftDeleteMany.mockResolvedValueOnce(3);

    const result: any = await exec({
      items: [
        { connectorEntityId: "ce-1", entityRecordId: "rec-1" },
        { connectorEntityId: "ce-1", entityRecordId: "rec-2" },
        { connectorEntityId: "ce-1", entityRecordId: "rec-3" },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.count).toBe(3);
    expect(result.items).toHaveLength(3);
    expect(mockAssertStationScope).toHaveBeenCalledTimes(1);
    expect(mockAssertWriteCapability).toHaveBeenCalledTimes(1);
    expect(mockSoftDeleteMany).toHaveBeenCalledWith(
      ["rec-1", "rec-2", "rec-3"],
      "user-1",
      "mock-tx",
      expect.any(Number)
    );
  });

  it("validation failure — record not found, nothing deleted", async () => {
    mockFindRecordById
      .mockResolvedValueOnce({ id: "rec-1", connectorEntityId: "ce-1" })
      .mockResolvedValueOnce(null);

    const result: any = await exec({
      items: [
        { connectorEntityId: "ce-1", entityRecordId: "rec-1" },
        { connectorEntityId: "ce-1", entityRecordId: "rec-missing" },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.failures).toBeDefined();
    expect(result.failures.some((f: any) => f.index === 1)).toBe(true);
    expect(mockSoftDeleteMany).not.toHaveBeenCalled();
  });

  it("validation failure — record belongs to wrong entity", async () => {
    mockFindRecordById.mockResolvedValueOnce({
      id: "rec-1",
      connectorEntityId: "ce-other",
    });

    const result: any = await exec({
      items: [{ connectorEntityId: "ce-1", entityRecordId: "rec-1" }],
    });

    expect(result.success).toBe(false);
    expect(mockSoftDeleteMany).not.toHaveBeenCalled();
  });

  it("returns error when write check fails", async () => {
    mockAssertWriteCapability.mockRejectedValueOnce(
      new Error("Write disabled")
    );

    const result: any = await exec({
      items: [{ connectorEntityId: "ce-1", entityRecordId: "rec-1" }],
    });

    expect(result.success).toBe(false);
    expect(mockSoftDeleteMany).not.toHaveBeenCalled();
  });
});
