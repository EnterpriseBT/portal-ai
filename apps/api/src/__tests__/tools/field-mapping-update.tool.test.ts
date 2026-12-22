/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockAssertStationScope = jest
  .fn<() => Promise<void>>()
  .mockResolvedValue(undefined);
const mockAssertWriteCapability = jest
  .fn<() => Promise<void>>()
  .mockResolvedValue(undefined);
const mockFindById = jest.fn<() => Promise<unknown>>().mockResolvedValue({
  id: "fm-1",
  connectorEntityId: "ce-1",
  organizationId: "org-1",
  sourceField: "Name",
  columnDefinitionId: "cd-1",
  isPrimaryKey: false,
  required: false,
  enumValues: ["a", "b"],
});
const mockFindColDef = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ id: "cd-1", type: "number" });
const mockUpdate = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ id: "fm-1" });
const mockTransaction = jest
  .fn<(fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>>()
  .mockImplementation((fn) => fn("mock-tx"));

jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  assertStationScope: mockAssertStationScope,
  assertWriteCapability: mockAssertWriteCapability,
}));
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      fieldMappings: { findById: mockFindById, update: mockUpdate },
      columnDefinitions: { findById: mockFindColDef },
    },
  },
}));
jest.unstable_mockModule("../../db/repositories/base.repository.js", () => ({
  Repository: { transaction: mockTransaction },
}));

// See field-mapping-create.tool.test.ts for rationale.
jest.unstable_mockModule(
  "../../services/wide-table-reconciler.service.js",
  () => ({
    wideTableReconcilerService: {
      reconcileEntity: jest.fn<any>().mockResolvedValue(undefined),
      ensureTable: jest.fn<any>().mockResolvedValue(undefined),
    },
  })
);

// #769: a change to how a mapping normalizes queues a revalidation.
const mockEnqueueAfterEdit = jest
  .fn<(...a: unknown[]) => Promise<void>>()
  .mockResolvedValue(undefined);
jest.unstable_mockModule("../../services/revalidation.service.js", () => ({
  RevalidationService: { enqueueAfterEdit: mockEnqueueAfterEdit },
}));

const { FieldMappingUpdateTool } =
  await import("../../tools/field-mapping-update.tool.js");

beforeEach(() => {
  jest.clearAllMocks();
});

type Item = {
  fieldMappingId: string;
  sourceField?: string;
  isPrimaryKey?: boolean;
  normalizedKey?: string;
  required?: boolean;
  defaultValue?: string | null;
  format?: string | null;
  enumValues?: string[] | null;
};
const exec = (input: { items: Item[] }) =>
  new FieldMappingUpdateTool().build("station-1", "org-1", "user-1").execute!(
    input,
    { toolCallId: "t", messages: [], abortSignal: new AbortController().signal }
  );

describe("FieldMappingUpdateTool", () => {
  it("#769: re-sending the same enumValues queues no revalidation", async () => {
    await exec({ items: [{ fieldMappingId: "fm-1", enumValues: ["a", "b"] }] });
    expect(mockEnqueueAfterEdit).not.toHaveBeenCalled();
  });

  it("#769: a change that affects validity queues one for the entity", async () => {
    await exec({ items: [{ fieldMappingId: "fm-1", required: true }] });
    expect(mockEnqueueAfterEdit).toHaveBeenCalledWith(
      "ce-1",
      "org-1",
      "user-1"
    );
  });

  it("single-item regression — updates sourceField", async () => {
    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1", sourceField: "Full Name" }],
    });
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      "fm-1",
      expect.objectContaining({ sourceField: "Full Name" }),
      "mock-tx"
    );
  });

  it("bulk update — 3 mappings updated in transaction", async () => {
    mockFindById
      .mockResolvedValueOnce({
        id: "fm-1",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "A",
        columnDefinitionId: "cd-1",
        isPrimaryKey: false,
      })
      .mockResolvedValueOnce({
        id: "fm-2",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "B",
        columnDefinitionId: "cd-2",
        isPrimaryKey: false,
      })
      .mockResolvedValueOnce({
        id: "fm-3",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "C",
        columnDefinitionId: "cd-3",
        isPrimaryKey: false,
      });

    const result: any = await exec({
      items: [
        { fieldMappingId: "fm-1", sourceField: "A2" },
        { fieldMappingId: "fm-2", isPrimaryKey: true },
        { fieldMappingId: "fm-3", required: true },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.count).toBe(3);
    expect(mockAssertStationScope).toHaveBeenCalledTimes(1); // grouped by ce-1
    expect(mockUpdate).toHaveBeenCalledTimes(3);
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it("validation failure — mapping not found", async () => {
    mockFindById.mockResolvedValueOnce(null);

    const result: any = await exec({
      items: [{ fieldMappingId: "fm-missing", sourceField: "X" }],
    });

    expect(result.success).toBe(false);
    expect(result.failures[0].error).toContain("not found");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("validation failure — wrong organization", async () => {
    mockFindById.mockResolvedValueOnce({
      id: "fm-1",
      connectorEntityId: "ce-1",
      organizationId: "other-org",
      sourceField: "A",
    });

    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1", sourceField: "X" }],
    });

    expect(result.success).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("scope check failure blocks all items", async () => {
    mockAssertStationScope.mockRejectedValueOnce(new Error("Scope fail"));

    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1", sourceField: "X" }],
    });

    expect(result.success).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

// #801: a normalizedKey becomes the `c_<key>` column, so it is capped like the
// request contract's.
describe("FieldMappingUpdateTool input limits", () => {
  const keyIssues = (normalizedKey: string) => {
    const result = new FieldMappingUpdateTool().schema.safeParse({
      items: [{ normalizedKey }],
    });
    return (result.error?.issues ?? []).filter((i) =>
      i.path.includes("normalizedKey")
    );
  };

  it("accepts a 58-character key and rejects 59", () => {
    expect(keyIssues("k".repeat(58))).toEqual([]);
    expect(keyIssues("k".repeat(59)).map((i) => i.message)).toContain(
      "Normalized key must be 58 characters or fewer"
    );
  });

  // #1349: decimal places belong to the column, not the mapping's format.
  it("refuses a retired number format, naming the fix", async () => {
    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1", format: "precision:2" }],
    });
    expect(result.success).toBe(false);
    expect(result.failures).toEqual([
      { index: 0, error: "Set decimal places on the column instead." },
    ]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("accepts a number source format", async () => {
    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1", format: "eu" }],
    });
    expect(result.success).toBe(true);
  });
});
