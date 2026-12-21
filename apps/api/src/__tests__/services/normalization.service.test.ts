import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFindMany = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      fieldMappings: {
        findMany: mockFindMany,
      },
    },
  },
}));

// Mock the schema import used by the service for the `eq()` call
jest.unstable_mockModule("../../db/schema/index.js", () => ({
  fieldMappings: { connectorEntityId: "connectorEntityId" },
}));

const { NormalizationService } =
  await import("../../services/normalization.service.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mapping(overrides: Record<string, unknown> = {}) {
  return {
    connectorEntityId: "ce-1",
    sourceField: "Name",
    normalizedKey: "name",
    required: false,
    defaultValue: null,
    format: null,
    enumValues: null,
    columnDefinition: {
      key: "name",
      type: "string",
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("NormalizationService.normalize", () => {
  it("normalizes data through field mappings using normalizedKey", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Full Name", normalizedKey: "full_name" }),
      mapping({
        sourceField: "Email Address",
        normalizedKey: "email",
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      "Full Name": "Jane Doe",
      "Email Address": "jane@example.com",
    });

    expect(result.normalizedData).toEqual({
      full_name: "Jane Doe",
      email: "jane@example.com",
    });
    expect(result.isValid).toBe(true);
    expect(result.validationErrors).toBeNull();
  });

  it("prefers normalizedKey-keyed input over sourceField (portal-origin writes)", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Full Name", normalizedKey: "full_name" }),
      mapping({
        sourceField: "Email Address",
        normalizedKey: "email",
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      full_name: "Jane Doe",
      email: "jane@example.com",
    });

    expect(result.normalizedData).toEqual({
      full_name: "Jane Doe",
      email: "jane@example.com",
    });
    expect(result.isValid).toBe(true);
    expect(result.validationErrors).toBeNull();
  });

  it("falls back to sourceField when normalizedKey is absent (connector sync payloads)", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Full Name", normalizedKey: "full_name" }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      "Full Name": "Jane Doe",
    });

    expect(result.normalizedData).toEqual({ full_name: "Jane Doe" });
    expect(result.isValid).toBe(true);
  });

  it("prefers normalizedKey value when both keys are present", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Full Name", normalizedKey: "full_name" }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      full_name: "Jane Doe",
      "Full Name": "Stale Value",
    });

    expect(result.normalizedData).toEqual({ full_name: "Jane Doe" });
  });

  it("omits unmapped source fields", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Name", normalizedKey: "name" }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Name: "Jane",
      Extra: "should be omitted",
    });

    expect(result.normalizedData).toEqual({ name: "Jane" });
    expect(result.normalizedData).not.toHaveProperty("Extra");
  });

  it("passes through data when no field mappings exist", async () => {
    mockFindMany.mockResolvedValue([]);

    const data = { foo: "bar", baz: 42 };
    const result = await NormalizationService.normalize("ce-1", data);

    expect(result.normalizedData).toEqual(data);
    expect(result.isValid).toBe(true);
    expect(result.validationErrors).toBeNull();
  });

  it("sets null for missing non-required source fields", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Name", normalizedKey: "name" }),
      mapping({
        sourceField: "Missing",
        normalizedKey: "missing_col",
        columnDefinition: {
          key: "missing_col",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Name: "Jane",
    });

    expect(result.normalizedData).toEqual({ name: "Jane", missing_col: null });
    expect(result.isValid).toBe(true);
  });

  it("records validation error for missing required field", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        required: true,
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {});

    expect(result.isValid).toBe(false);
    expect(result.validationErrors).toEqual([
      { field: "email", error: "Required field is missing" },
    ]);
    expect(result.normalizedData.email).toBeNull();
  });

  it("applies defaultValue when source is null", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Status",
        normalizedKey: "status",
        defaultValue: "active",
        columnDefinition: {
          key: "status",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Status: null,
    });

    expect(result.normalizedData.status).toBe("active");
    expect(result.isValid).toBe(true);
  });

  it("applies defaultValue for required field — no error", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Status",
        normalizedKey: "status",
        required: true,
        defaultValue: "pending",
        columnDefinition: {
          key: "status",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {});

    expect(result.normalizedData.status).toBe("pending");
    expect(result.isValid).toBe(true);
  });

  it("coerces number from string", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Amount",
        normalizedKey: "amount",
        columnDefinition: {
          key: "amount",
          type: "number",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Amount: "$1,234",
    });

    expect(result.normalizedData.amount).toBe("1234");
    expect(result.isValid).toBe(true);
  });

  // #1349: the column's scale rounds half-even; a null scale keeps every digit.
  it.each([
    [2, "12.345", "12.34"],
    [0, "2.5", "2"],
    [null, "12.345", "12.345"],
  ])("rounds to the column's scale %p", async (scale, input, expected) => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Amount",
        normalizedKey: "amount",
        columnDefinition: {
          key: "amount",
          type: "number",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
          scale,
        },
      }),
    ]);
    const result = await NormalizationService.normalize("ce-1", {
      Amount: input,
    });
    expect(result.normalizedData.amount).toBe(expected);
  });

  // #1349 review: the pattern sees the value as given, not rounded.
  it.each([
    ["12.7", false, "Must be a whole number"],
    ["12", true, undefined],
  ])(
    "checks an Integer column's pattern before rounding %p",
    async (input, valid, error) => {
      mockFindMany.mockResolvedValue([
        mapping({
          sourceField: "Seats",
          normalizedKey: "seats",
          columnDefinition: {
            key: "integer",
            type: "number",
            validationPattern: "^-?\\d+$",
            validationMessage: "Must be a whole number",
            canonicalFormat: null,
            scale: 0,
          },
        }),
      ]);
      const result = await NormalizationService.normalize("ce-1", {
        Seats: input,
      });
      expect(result.isValid).toBe(valid);
      expect(result.validationErrors).toEqual(
        error ? [{ field: "seats", error }] : null
      );
    }
  );

  it("still refuses unit text in a number cell", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Power",
        normalizedKey: "power",
        columnDefinition: {
          key: "power",
          type: "number",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
          scale: 0,
        },
      }),
    ]);
    const result = await NormalizationService.normalize("ce-1", {
      Power: "10 HP",
    });
    expect(result.isValid).toBe(false);
    expect(result.validationErrors).toEqual([
      { field: "power", error: "Expected a number" },
    ]);
  });

  it("records coercion error for invalid number", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Amount",
        normalizedKey: "amount",
        columnDefinition: {
          key: "amount",
          type: "number",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Amount: "abc",
    });

    expect(result.isValid).toBe(false);
    expect(result.validationErrors![0].field).toBe("amount");
    expect(result.normalizedData.amount).toBeNull();
  });

  it("coerces boolean from string", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Active",
        normalizedKey: "active",
        columnDefinition: {
          key: "active",
          type: "boolean",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Active: "yes",
    });

    expect(result.normalizedData.active).toBe(true);
  });

  it("coerces boolean with custom format labels", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Active",
        normalizedKey: "active",
        format: "active/inactive",
        columnDefinition: {
          key: "active",
          type: "boolean",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Active: "inactive",
    });

    expect(result.normalizedData.active).toBe(false);
  });

  it("coerces date with format hint", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "DOB",
        normalizedKey: "dob",
        format: "MM/dd/yyyy",
        columnDefinition: {
          key: "dob",
          type: "date",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      DOB: "01/15/2024",
    });

    expect(result.normalizedData.dob).toBe("2024-01-15");
  });

  it("validates enum values", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Status",
        normalizedKey: "status",
        enumValues: ["active", "inactive"],
        columnDefinition: {
          key: "status",
          type: "enum",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Status: "unknown",
    });

    expect(result.isValid).toBe(false);
    expect(result.validationErrors![0].field).toBe("status");
    expect(result.validationErrors![0].error).toContain("not one of");
  });

  it("validates pattern with custom message", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: "^.+@.+\\..+$",
          validationMessage: "Must be a valid email",
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Email: "bad",
    });

    expect(result.isValid).toBe(false);
    expect(result.validationErrors![0]).toEqual({
      field: "email",
      error: "Must be a valid email",
    });
  });

  it("applies canonicalFormat for string type", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: "lowercase",
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Email: "JANE@EXAMPLE.COM",
    });

    expect(result.normalizedData.email).toBe("jane@example.com");
  });

  it("collects multiple errors across fields", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        required: true,
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
      mapping({
        sourceField: "Amount",
        normalizedKey: "amount",
        columnDefinition: {
          key: "amount",
          type: "number",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", {
      Amount: "abc",
    });

    expect(result.isValid).toBe(false);
    expect(result.validationErrors).toHaveLength(2);
    expect(result.validationErrors!.map((e) => e.field).sort()).toEqual([
      "amount",
      "email",
    ]);
  });

  it("stores coerced value even when validation fails (enum/pattern)", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Code",
        normalizedKey: "code",
        enumValues: ["A", "B"],
        columnDefinition: {
          key: "code",
          type: "enum",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const result = await NormalizationService.normalize("ce-1", { Code: "C" });

    // Value is stored even though enum validation failed
    expect(result.normalizedData.code).toBe("C");
    expect(result.isValid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// normalizeMany
// ---------------------------------------------------------------------------

describe("NormalizationService.normalizeMany", () => {
  it("loads mappings once and normalizes all items", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Name", normalizedKey: "name" }),
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const results = await NormalizationService.normalizeMany("ce-1", [
      { Name: "Alice", Email: "alice@example.com" },
      { Name: "Bob", Email: "bob@example.com" },
      { Name: "Charlie", Email: "charlie@example.com" },
    ]);

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(3);
    expect(results[0].normalizedData).toEqual({
      name: "Alice",
      email: "alice@example.com",
    });
    expect(results[1].normalizedData).toEqual({
      name: "Bob",
      email: "bob@example.com",
    });
    expect(results[2].normalizedData).toEqual({
      name: "Charlie",
      email: "charlie@example.com",
    });
    expect(results.every((r) => r.isValid)).toBe(true);
  });

  it("returns empty array for empty input", async () => {
    mockFindMany.mockResolvedValue([
      mapping({ sourceField: "Name", normalizedKey: "name" }),
    ]);

    const results = await NormalizationService.normalizeMany("ce-1", []);

    expect(results).toEqual([]);
    expect(mockFindMany).toHaveBeenCalledTimes(1);
  });

  it("reports per-item validation errors independently", async () => {
    mockFindMany.mockResolvedValue([
      mapping({
        sourceField: "Email",
        normalizedKey: "email",
        required: true,
        columnDefinition: {
          key: "email",
          type: "string",
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
        },
      }),
    ]);

    const results = await NormalizationService.normalizeMany("ce-1", [
      { Email: "alice@example.com" },
      {},
    ]);

    expect(results[0].isValid).toBe(true);
    expect(results[1].isValid).toBe(false);
    expect(results[1].validationErrors).toEqual([
      { field: "email", error: "Required field is missing" },
    ]);
  });
});
