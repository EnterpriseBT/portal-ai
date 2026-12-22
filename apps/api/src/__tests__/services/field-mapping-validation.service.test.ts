import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFindMappingById = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockFindMany = jest
  .fn<(...args: unknown[]) => Promise<unknown[]>>()
  .mockResolvedValue([]);
const mockCountByEntityId = jest.fn<(...args: unknown[]) => Promise<number>>();
const mockSoftDeleteMapping = jest
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue(undefined);
const mockUpdate = jest
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue(undefined);
const mockFindCounterpart = jest
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue(null);
const mockSoftDeleteGroupMembers = jest
  .fn<(...args: unknown[]) => Promise<number>>()
  .mockResolvedValue(0);
const mockConnectorEntitiesFindById =
  jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockTransaction =
  jest.fn<(fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      fieldMappings: {
        findById: mockFindMappingById,
        findMany: mockFindMany,
        softDelete: mockSoftDeleteMapping,
        update: mockUpdate,
        findCounterpart: mockFindCounterpart,
      },
      connectorEntities: {
        findById: mockConnectorEntitiesFindById,
      },
      entityRecords: {
        countByConnectorEntityId: mockCountByEntityId,
      },
      entityGroupMembers: {
        softDeleteByLinkFieldMappingId: mockSoftDeleteGroupMembers,
      },
    },
    // #802: validateDelete runs its view check in a short transaction.
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn("tx-check"),
  },
}));

const mockAssertNotInViews = jest
  .fn<(...args: unknown[]) => Promise<void>>()
  .mockResolvedValue(undefined);

jest.unstable_mockModule(
  "../../services/curated-view-dependency.service.js",
  () => ({
    CuratedViewDependencyService: {
      assertMappingsNotInViews: mockAssertNotInViews,
      assertKeyRenameKeepsViews: jest.fn(async () => undefined),
    },
  })
);

jest.unstable_mockModule("../../db/repositories/base.repository.js", () => ({
  Repository: {
    transaction: mockTransaction,
  },
}));

// Need to mock the schema import used by the service for eq()
jest.unstable_mockModule("../../db/schema/index.js", () => ({
  fieldMappings: { id: "field_mappings.id" },
  // #769: lockEntityIds looks the counterpart's entity up by key.
  connectorEntities: {
    id: "connector_entities.id",
    key: "connector_entities.key",
    organizationId: "connector_entities.organization_id",
    deleted: "connector_entities.deleted",
  },
}));

const { FieldMappingValidationService } =
  await import("../../services/field-mapping-validation.service.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.clearAllMocks();
  mockTransaction.mockImplementation(async (fn) => fn("tx-mock"));
});

// ---------------------------------------------------------------------------
// validateNormalizedKey
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.validateNormalizedKey", () => {
  it("accepts valid normalizedKey formats", () => {
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("email")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("first_name")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("field123")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("a")
    ).not.toThrow();
  });

  it("rejects normalizedKey that does not match /^[a-z][a-z0-9_]*$/", () => {
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("Invalid")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_NORMALIZED_KEY" })
    );
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("123abc")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_NORMALIZED_KEY" })
    );
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("_leading")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_NORMALIZED_KEY" })
    );
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("has space")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_NORMALIZED_KEY" })
    );
    expect(() =>
      FieldMappingValidationService.validateNormalizedKey("")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_NORMALIZED_KEY" })
    );
  });
});

// ---------------------------------------------------------------------------
// validateNormalizedKeyUniqueness
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.validateNormalizedKeyUniqueness", () => {
  it("resolves when no duplicate exists", async () => {
    mockFindMany.mockResolvedValue([]);

    await expect(
      FieldMappingValidationService.validateNormalizedKeyUniqueness(
        "ce-1",
        "email"
      )
    ).resolves.toBeUndefined();
  });

  it("throws FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY when duplicate exists", async () => {
    mockFindMany.mockResolvedValue([
      { id: "fm-other", normalizedKey: "email" },
    ]);

    await expect(
      FieldMappingValidationService.validateNormalizedKeyUniqueness(
        "ce-1",
        "email"
      )
    ).rejects.toMatchObject({ code: "FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY" });
  });

  it("allows duplicate when excludeId matches the existing mapping", async () => {
    mockFindMany.mockResolvedValue([{ id: "fm-self", normalizedKey: "email" }]);

    await expect(
      FieldMappingValidationService.validateNormalizedKeyUniqueness(
        "ce-1",
        "email",
        "fm-self"
      )
    ).resolves.toBeUndefined();
  });

  it("rejects duplicate even with excludeId when a different mapping conflicts", async () => {
    mockFindMany.mockResolvedValue([
      { id: "fm-other", normalizedKey: "email" },
    ]);

    await expect(
      FieldMappingValidationService.validateNormalizedKeyUniqueness(
        "ce-1",
        "email",
        "fm-self"
      )
    ).rejects.toMatchObject({ code: "FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY" });
  });
});

// ---------------------------------------------------------------------------
// validateEnumValues
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.validateEnumValues", () => {
  it("accepts null enumValues", () => {
    expect(() =>
      FieldMappingValidationService.validateEnumValues(null)
    ).not.toThrow();
  });

  it("accepts undefined enumValues", () => {
    expect(() =>
      FieldMappingValidationService.validateEnumValues(undefined)
    ).not.toThrow();
  });

  it("accepts valid array of non-empty strings", () => {
    expect(() =>
      FieldMappingValidationService.validateEnumValues(["a", "b", "c"])
    ).not.toThrow();
  });

  it("rejects empty array", () => {
    expect(() => FieldMappingValidationService.validateEnumValues([])).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_ENUM_VALUES" })
    );
  });

  it("rejects array with empty strings", () => {
    expect(() =>
      FieldMappingValidationService.validateEnumValues(["valid", ""])
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_ENUM_VALUES" })
    );
  });

  it("rejects array with whitespace-only strings", () => {
    expect(() =>
      FieldMappingValidationService.validateEnumValues(["valid", "   "])
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_ENUM_VALUES" })
    );
  });
});

// ---------------------------------------------------------------------------
// validateFormat
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.validateFormat", () => {
  it("accepts null format for any type", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat(null, "boolean")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateFormat(null, "string")
    ).not.toThrow();
  });

  it("accepts undefined format for any type", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat(undefined, "boolean")
    ).not.toThrow();
  });

  it("accepts valid boolean format (trueLabel/falseLabel)", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat("Yes/No", "boolean")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateFormat("true/false", "boolean")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateFormat("1/0", "boolean")
    ).not.toThrow();
  });

  it("rejects invalid boolean format (no separator)", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat("yes", "boolean")
    ).toThrow(
      expect.objectContaining({ code: "FIELD_MAPPING_INVALID_FORMAT" })
    );
  });

  it("allows any format for non-boolean types", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat("YYYY-MM-DD", "date")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateFormat("email", "string")
    ).not.toThrow();
    expect(() =>
      FieldMappingValidationService.validateFormat("#.##0,00", "number")
    ).not.toThrow();
  });

  // #1349: decimal places live on the column now.
  it.each(["currency", "precision:2"])(
    "refuses the retired number format %p",
    (format) => {
      expect(() =>
        FieldMappingValidationService.validateFormat(format, "number")
      ).toThrow(
        expect.objectContaining({
          code: ApiCode.FIELD_MAPPING_INVALID_FORMAT,
          message: "Set decimal places on the column instead.",
        })
      );
    }
  );

  it.each(["eu", ",", "#,##0.00", "$#,##0"])(
    "allows the number source format %p",
    (format) => {
      expect(() =>
        FieldMappingValidationService.validateFormat(format, "number")
      ).not.toThrow();
    }
  );

  it("refuses a number format with letters", () => {
    expect(() =>
      FieldMappingValidationService.validateFormat("anything", "number")
    ).toThrow(
      expect.objectContaining({ code: ApiCode.FIELD_MAPPING_INVALID_FORMAT })
    );
  });
});

// ---------------------------------------------------------------------------
// validateDelete
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.validateDelete", () => {
  it("passes when entity has no records", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      connectorEntityId: "ce-1",
    });
    mockCountByEntityId.mockResolvedValue(0);

    await expect(
      FieldMappingValidationService.validateDelete("fm-1")
    ).resolves.toBeUndefined();
  });

  it("throws FIELD_MAPPING_DELETE_HAS_RECORDS when records exist", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      connectorEntityId: "ce-1",
    });
    mockCountByEntityId.mockResolvedValue(10);

    await expect(
      FieldMappingValidationService.validateDelete("fm-1")
    ).rejects.toMatchObject({
      code: "FIELD_MAPPING_DELETE_HAS_RECORDS",
    });
  });
});

// ---------------------------------------------------------------------------
// executeDelete
// ---------------------------------------------------------------------------

describe("FieldMappingValidationService.executeDelete", () => {
  it("cascade soft-deletes group members", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      refEntityKey: null,
      refNormalizedKey: null,
    });
    mockSoftDeleteGroupMembers.mockResolvedValue(3);

    const result = await FieldMappingValidationService.executeDelete(
      "fm-1",
      "user-1"
    );

    expect(result.cascadedEntityGroupMembers).toBe(3);
    expect(mockSoftDeleteMapping).toHaveBeenCalledWith(
      "fm-1",
      "user-1",
      "tx-mock"
    );
  });

  it("#802: re-checks the views under the lock, in the deleting transaction", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      sourceField: "Email",
      refEntityKey: null,
      refNormalizedKey: null,
    });

    await FieldMappingValidationService.executeDelete("fm-1", "user-1");

    expect(mockAssertNotInViews).toHaveBeenCalledWith(
      "org-1",
      [expect.objectContaining({ id: "fm-1" })],
      'field mapping "Email"',
      "tx-mock"
    );
    expect(mockAssertNotInViews.mock.invocationCallOrder[0]).toBeLessThan(
      mockSoftDeleteMapping.mock.invocationCallOrder[0]
    );
  });

  it("#802: a refusal leaves the mapping alone", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      sourceField: "Email",
    });
    mockAssertNotInViews.mockRejectedValueOnce(
      Object.assign(new Error("in use"), {
        code: "FIELD_MAPPING_DELETE_IN_VIEW",
      })
    );

    await expect(
      FieldMappingValidationService.executeDelete("fm-1", "user-1")
    ).rejects.toMatchObject({ code: "FIELD_MAPPING_DELETE_IN_VIEW" });
    expect(mockSoftDeleteMapping).not.toHaveBeenCalled();
  });

  it("clears counterpart ref fields when bidirectional pair exists", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      refEntityKey: "tags",
      refNormalizedKey: "contact_id",
    });
    mockConnectorEntitiesFindById.mockResolvedValue({
      id: "ce-1",
      key: "contacts",
    });
    mockFindCounterpart.mockResolvedValue({ id: "fm-2" });

    const result = await FieldMappingValidationService.executeDelete(
      "fm-1",
      "user-1"
    );

    expect(result.counterpartCleared).toBe(true);
    expect(mockFindCounterpart).toHaveBeenCalledWith(
      "org-1",
      "contacts",
      "tags",
      "contact_id",
      "tx-mock"
    );
    expect(mockUpdate).toHaveBeenCalledWith(
      "fm-2",
      expect.objectContaining({
        refNormalizedKey: null,
        refEntityKey: null,
      }),
      "tx-mock"
    );
  });

  it("returns counterpartCleared: false when no ref fields", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      refEntityKey: null,
      refNormalizedKey: null,
    });

    const result = await FieldMappingValidationService.executeDelete(
      "fm-1",
      "user-1"
    );

    expect(result.counterpartCleared).toBe(false);
    expect(mockFindCounterpart).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns counterpartCleared: false when counterpart does not point back", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      refEntityKey: "tags",
      refNormalizedKey: "contact_id",
    });
    mockConnectorEntitiesFindById.mockResolvedValue({
      id: "ce-1",
      key: "contacts",
    });
    mockFindCounterpart.mockResolvedValue(null);

    const result = await FieldMappingValidationService.executeDelete(
      "fm-1",
      "user-1"
    );

    expect(result.counterpartCleared).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("uses provided client directly without creating a transaction", async () => {
    mockFindMappingById.mockResolvedValue({
      id: "fm-1",
      organizationId: "org-1",
      connectorEntityId: "ce-1",
      refEntityKey: null,
      refNormalizedKey: null,
    });
    mockSoftDeleteGroupMembers.mockResolvedValue(0);

    const externalTx = "external-tx" as unknown;

    await FieldMappingValidationService.executeDelete(
      "fm-1",
      "user-1",
      externalTx as never
    );

    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockSoftDeleteMapping).toHaveBeenCalledWith(
      "fm-1",
      "user-1",
      "external-tx"
    );
  });
});
