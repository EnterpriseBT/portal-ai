import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFindByColumnDefId =
  jest.fn<(...args: unknown[]) => Promise<unknown[]>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      fieldMappings: {
        findByColumnDefinitionId: mockFindByColumnDefId,
      },
    },
  },
}));

const { ColumnDefinitionValidationService } =
  await import("../../services/column-definition-validation.service.js");

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ColumnDefinitionValidationService.validatePattern", () => {
  it("accepts a valid regex pattern", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern("^[A-Z]+$")
    ).not.toThrow();
  });

  it("accepts a complex valid regex", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern("^[^@]+@[^@]+\\.[^@]+$")
    ).not.toThrow();
  });

  it("accepts null (no validation pattern)", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern(null)
    ).not.toThrow();
  });

  it("accepts undefined (no validation pattern)", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern(undefined)
    ).not.toThrow();
  });

  it("rejects an invalid regex pattern", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern("[invalid(")
    ).toThrow(
      expect.objectContaining({
        status: 400,
        code: "COLUMN_DEFINITION_INVALID_VALIDATION_PATTERN",
      })
    );
  });

  it("rejects another invalid regex (unbalanced group)", () => {
    expect(() =>
      ColumnDefinitionValidationService.validatePattern("(abc")
    ).toThrow(
      expect.objectContaining({
        status: 400,
        code: "COLUMN_DEFINITION_INVALID_VALIDATION_PATTERN",
      })
    );
  });
});

describe("ColumnDefinitionValidationService.validateDelete", () => {
  it("passes when no field mappings reference it", async () => {
    mockFindByColumnDefId.mockResolvedValue([]);

    await expect(
      ColumnDefinitionValidationService.validateDelete("cd-1")
    ).resolves.toBeUndefined();
  });

  it("throws COLUMN_DEFINITION_HAS_DEPENDENCIES when referenced", async () => {
    mockFindByColumnDefId.mockResolvedValue([{ id: "fm-1" }]);

    await expect(
      ColumnDefinitionValidationService.validateDelete("cd-1")
    ).rejects.toMatchObject({
      code: "COLUMN_DEFINITION_HAS_DEPENDENCIES",
    });
  });
});

describe("ColumnDefinitionValidationService.resolveNumberFields (#1349)", () => {
  const stored = {
    type: "number",
    canonicalFormat: null,
    scale: 2,
    unitCurrency: "USD",
    unitBuiltin: null,
    unitOrgUnitId: null,
  };

  it("keeps stored values the body doesn't name, and returns only number fields", () => {
    const out = ColumnDefinitionValidationService.resolveNumberFields(
      { ...stored, label: "Rent" } as typeof stored,
      { scale: 3 }
    );
    expect(out).toEqual({
      canonicalFormat: null,
      scale: 3,
      unitCurrency: "USD",
      unitBuiltin: null,
      unitOrgUnitId: null,
    });
  });

  it("switching to one named unit clears the other", () => {
    expect(
      ColumnDefinitionValidationService.resolveNumberFields(
        { ...stored, unitBuiltin: "sqft" },
        { unitOrgUnitId: "u1" }
      )
    ).toMatchObject({ unitBuiltin: null, unitOrgUnitId: "u1" });
  });

  it("refuses both named units at once", () => {
    expect(() =>
      ColumnDefinitionValidationService.resolveNumberFields(stored, {
        unitBuiltin: "sqft",
        unitOrgUnitId: "u1",
      })
    ).toThrow(/Pick one unit/);
  });

  it("refuses number fields on a stored non-number column", () => {
    expect(() =>
      ColumnDefinitionValidationService.resolveNumberFields(
        { ...stored, type: "string", scale: null, unitCurrency: null },
        { scale: 2 }
      )
    ).toThrow(/Only number columns/);
  });

  it("refuses a canonical format on a number column", () => {
    expect(() =>
      ColumnDefinitionValidationService.resolveNumberFields(null, {
        type: "number",
        canonicalFormat: "$#,##0.00",
      })
    ).toThrow(/instead of a format/);
  });

  it("a type change away from number clears scale and unit", () => {
    expect(
      ColumnDefinitionValidationService.resolveNumberFields(stored, {
        type: "string",
      })
    ).toMatchObject({ scale: null, unitCurrency: null });
  });

  it("a type change to number clears the canonical format", () => {
    expect(
      ColumnDefinitionValidationService.resolveNumberFields(
        {
          ...stored,
          type: "string",
          canonicalFormat: "trim",
          scale: null,
          unitCurrency: null,
        },
        { type: "number" }
      )
    ).toMatchObject({ canonicalFormat: null });
  });
});
