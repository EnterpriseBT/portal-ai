/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";

const mockAssertStationScope = jest.fn<any>().mockResolvedValue(undefined);
const mockAssertWriteCapability = jest.fn<any>().mockResolvedValue(undefined);
const mockFindById = jest.fn<any>().mockResolvedValue({
  id: "fm-1",
  connectorEntityId: "ce-1",
  organizationId: "org-1",
  sourceField: "Name",
});
const mockValidateDelete = jest.fn<any>().mockResolvedValue(undefined);
const mockExecuteDelete = jest.fn<any>().mockResolvedValue({
  cascadedEntityGroupMembers: 2,
  counterpartCleared: true,
});

jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  assertStationScope: mockAssertStationScope,
  assertWriteCapability: mockAssertWriteCapability,
}));
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { fieldMappings: { findById: mockFindById } } },
}));
jest.unstable_mockModule(
  "../../services/field-mapping-validation.service.js",
  () => ({
    FieldMappingValidationService: {
      validateDelete: mockValidateDelete,
      executeDelete: mockExecuteDelete,
    },
  })
);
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
const { FieldMappingDeleteTool } =
  await import("../../tools/field-mapping-delete.tool.js");

beforeEach(() => {
  jest.clearAllMocks();
});

type Item = { fieldMappingId: string };
const exec = (input: { items: Item[] }) =>
  new FieldMappingDeleteTool().build("station-1", "org-1", "user-1").execute!(
    input,
    { toolCallId: "t", messages: [], abortSignal: new AbortController().signal }
  );

describe("FieldMappingDeleteTool", () => {
  it("single-item regression — deletes with cascaded counts", async () => {
    const result: any = await exec({ items: [{ fieldMappingId: "fm-1" }] });
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].entityId).toBe("fm-1");
    expect(mockValidateDelete).toHaveBeenCalledWith("fm-1");
    expect(mockExecuteDelete).toHaveBeenCalledWith("fm-1", "user-1");
  });

  it("bulk delete — 3 mappings deleted sequentially", async () => {
    mockFindById
      .mockResolvedValueOnce({
        id: "fm-1",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "A",
      })
      .mockResolvedValueOnce({
        id: "fm-2",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "B",
      })
      .mockResolvedValueOnce({
        id: "fm-3",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "C",
      });
    mockExecuteDelete
      .mockResolvedValueOnce({
        cascadedEntityGroupMembers: 1,
        counterpartCleared: false,
      })
      .mockResolvedValueOnce({
        cascadedEntityGroupMembers: 0,
        counterpartCleared: false,
      })
      .mockResolvedValueOnce({
        cascadedEntityGroupMembers: 0,
        counterpartCleared: true,
      });

    const result: any = await exec({
      items: [
        { fieldMappingId: "fm-1" },
        { fieldMappingId: "fm-2" },
        { fieldMappingId: "fm-3" },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.count).toBe(3);
    expect(mockValidateDelete).toHaveBeenCalledTimes(3);
    expect(mockExecuteDelete).toHaveBeenCalledTimes(3);
    // Validate all called before any execute
    const validateOrder = mockValidateDelete.mock.invocationCallOrder;
    const executeOrder = mockExecuteDelete.mock.invocationCallOrder;
    expect(Math.max(...validateOrder)).toBeLessThan(Math.min(...executeOrder));
  });

  it("validation failure — one mapping fails validateDelete, nothing deleted", async () => {
    mockFindById
      .mockResolvedValueOnce({
        id: "fm-1",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "A",
      })
      .mockResolvedValueOnce({
        id: "fm-2",
        connectorEntityId: "ce-1",
        organizationId: "org-1",
        sourceField: "B",
      });
    mockValidateDelete
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Has records"));

    const result: any = await exec({
      items: [{ fieldMappingId: "fm-1" }, { fieldMappingId: "fm-2" }],
    });

    expect(result.success).toBe(false);
    expect(result.failures.some((f: any) => f.index === 1)).toBe(true);
    expect(mockExecuteDelete).not.toHaveBeenCalled();
  });

  it("#802: a mapping a curated view uses is refused with the reason, nothing deleted", async () => {
    // The real refusal: a 409 from CuratedViewDependencyService, which
    // toolFailure relays with its message and code (#1161).
    mockValidateDelete.mockRejectedValueOnce(
      new ApiError(
        409,
        ApiCode.FIELD_MAPPING_DELETE_IN_VIEW,
        'Cannot delete field mapping "Name": 1 curated view uses it. Edit or delete that view first.'
      )
    );

    const result: any = await exec({ items: [{ fieldMappingId: "fm-1" }] });

    expect(result.success).toBe(false);
    expect(result.failures).toEqual([
      {
        index: 0,
        error: expect.stringContaining("curated view uses it"),
        code: ApiCode.FIELD_MAPPING_DELETE_IN_VIEW,
      },
    ]);
    expect(mockExecuteDelete).not.toHaveBeenCalled();
  });

  it("validation failure — mapping not found", async () => {
    mockFindById.mockResolvedValueOnce(null);

    const result: any = await exec({
      items: [{ fieldMappingId: "fm-missing" }],
    });

    expect(result.success).toBe(false);
    expect(mockExecuteDelete).not.toHaveBeenCalled();
  });

  it("scope check failure blocks deletion", async () => {
    mockAssertStationScope.mockRejectedValueOnce(new Error("Scope fail"));

    const result: any = await exec({ items: [{ fieldMappingId: "fm-1" }] });

    expect(result.success).toBe(false);
    expect(mockExecuteDelete).not.toHaveBeenCalled();
  });
});
