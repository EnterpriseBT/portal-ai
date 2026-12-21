import {
  ColumnDefinitionListRequestQuerySchema,
  ColumnDefinitionListResponsePayloadSchema,
  ColumnDefinitionGetResponsePayloadSchema,
  ColumnDefinitionCreateRequestBodySchema,
  ColumnDefinitionCreateResponsePayloadSchema,
  ColumnDefinitionUpdateRequestBodySchema,
  ColumnDefinitionUpdateResponsePayloadSchema,
} from "../../contracts/column-definition.contract.js";
import { ColumnDefinitionSchema } from "../../models/column-definition.model.js";

// #688: list and get rows carry the caller's capabilities.
const CAPS = { read: true, write: true, delete: false };

// ── Helpers ──────────────────────────────────────────────────────────

const validColumnDefinition = {
  id: "cd-1",
  organizationId: "org-1",
  key: "email",
  label: "Email",
  type: "string",
  description: "Primary email",
  validationPattern: null,
  validationMessage: null,
  canonicalFormat: null,
  system: false,
  geoRole: null,
  scale: null,
  unitCurrency: null,
  unitBuiltin: null,
  unitOrgUnitId: null,
  created: Date.now(),
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

// ── List request query ───────────────────────────────────────────────

describe("ColumnDefinitionListRequestQuerySchema", () => {
  it("should accept an empty query (pagination defaults only)", () => {
    const result = ColumnDefinitionListRequestQuerySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("should apply pagination defaults", () => {
    const result = ColumnDefinitionListRequestQuerySchema.parse({});
    expect(result.limit).toBe(20);
    expect(result.offset).toBe(0);
    expect(result.sortBy).toBe("created");
    expect(result.sortOrder).toBe("asc");
  });

  it("should accept optional type filter", () => {
    const result = ColumnDefinitionListRequestQuerySchema.parse({
      type: "string",
    });
    expect(result.type).toBe("string");
  });

  it("should accept any string as type filter (multi-type support)", () => {
    const result = ColumnDefinitionListRequestQuerySchema.safeParse({
      type: "string,number",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.type).toBe("string,number");
    }
  });

  it("should cap limit at 100", () => {
    const result = ColumnDefinitionListRequestQuerySchema.parse({
      limit: "500",
    });
    expect(result.limit).toBe(100);
  });

  it("should accept search, sortBy, and sortOrder", () => {
    const result = ColumnDefinitionListRequestQuerySchema.parse({
      search: "email",
      sortBy: "key",
      sortOrder: "desc",
    });
    expect(result.search).toBe("email");
    expect(result.sortBy).toBe("key");
    expect(result.sortOrder).toBe("desc");
  });

  it("should accept a system filter of 'true' or 'false'", () => {
    expect(
      ColumnDefinitionListRequestQuerySchema.safeParse({ system: "true" })
        .success
    ).toBe(true);
    expect(
      ColumnDefinitionListRequestQuerySchema.safeParse({ system: "false" })
        .success
    ).toBe(true);
  });

  it("should reject a system filter with any other value", () => {
    expect(
      ColumnDefinitionListRequestQuerySchema.safeParse({ system: "yes" })
        .success
    ).toBe(false);
    expect(
      ColumnDefinitionListRequestQuerySchema.safeParse({ system: "1" }).success
    ).toBe(false);
  });
});

// ── List response ────────────────────────────────────────────────────

describe("ColumnDefinitionListResponsePayloadSchema", () => {
  it("should accept a valid response payload", () => {
    const result = ColumnDefinitionListResponsePayloadSchema.safeParse({
      total: 1,
      limit: 20,
      offset: 0,
      columnDefinitions: [{ ...validColumnDefinition, capabilities: CAPS }],
    });
    expect(result.success).toBe(true);
  });

  it("should accept an empty array of column definitions", () => {
    const result = ColumnDefinitionListResponsePayloadSchema.safeParse({
      total: 0,
      limit: 20,
      offset: 0,
      columnDefinitions: [],
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing pagination fields", () => {
    const result = ColumnDefinitionListResponsePayloadSchema.safeParse({
      columnDefinitions: [],
    });
    expect(result.success).toBe(false);
  });
});

// ── Get response ─────────────────────────────────────────────────────

describe("ColumnDefinitionGetResponsePayloadSchema", () => {
  it("should accept a valid get response", () => {
    const result = ColumnDefinitionGetResponsePayloadSchema.safeParse({
      columnDefinition: { ...validColumnDefinition, capabilities: CAPS },
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing columnDefinition", () => {
    const result = ColumnDefinitionGetResponsePayloadSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

// ── Create request body ──────────────────────────────────────────────

describe("ColumnDefinitionCreateRequestBodySchema", () => {
  it("should accept a valid create body with required fields only", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "email",
      label: "Email",
      type: "string",
    });
    expect(result.success).toBe(true);
  });

  it("should apply defaults for optional fields", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.parse({
      key: "email",
      label: "Email",
      type: "string",
    });
    expect(result.description).toBeNull();
    expect(result.validationPattern).toBeNull();
    expect(result.validationMessage).toBeNull();
    expect(result.canonicalFormat).toBeNull();
  });

  it("should accept all optional fields", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "status",
      label: "Status",
      type: "enum",
      description: "Account status",
      validationPattern: "^(active|inactive)$",
      validationMessage: "Must be active or inactive",
      canonicalFormat: null,
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing key", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      label: "Email",
      type: "string",
    });
    expect(result.success).toBe(false);
  });

  it("should reject invalid key format", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "Invalid-Key",
      label: "Email",
      type: "string",
    });
    expect(result.success).toBe(false);
  });

  it("should reject empty label", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "email",
      label: "",
      type: "string",
    });
    expect(result.success).toBe(false);
  });

  it("should reject invalid type", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "email",
      label: "Email",
      type: "bigint",
    });
    expect(result.success).toBe(false);
  });
});

// ── Create response ──────────────────────────────────────────────────

describe("ColumnDefinitionCreateResponsePayloadSchema", () => {
  it("should accept a valid create response", () => {
    const result = ColumnDefinitionCreateResponsePayloadSchema.safeParse({
      columnDefinition: validColumnDefinition,
    });
    expect(result.success).toBe(true);
  });
});

// ── Update request body ──────────────────────────────────────────────

describe("ColumnDefinitionUpdateRequestBodySchema", () => {
  it("should accept a partial update with label only", () => {
    const result = ColumnDefinitionUpdateRequestBodySchema.safeParse({
      label: "Updated Label",
    });
    expect(result.success).toBe(true);
  });

  it("should accept an empty object (no-op update)", () => {
    const result = ColumnDefinitionUpdateRequestBodySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("should accept all updatable fields", () => {
    const result = ColumnDefinitionUpdateRequestBodySchema.safeParse({
      label: "New Label",
      type: "enum",
      description: "Updated description",
      validationPattern: "^(active|inactive)$",
      validationMessage: "Must be active or inactive",
      canonicalFormat: null,
    });
    expect(result.success).toBe(true);
  });

  it("should reject invalid type value", () => {
    const result = ColumnDefinitionUpdateRequestBodySchema.safeParse({
      type: "bigint",
    });
    expect(result.success).toBe(false);
  });

  it("should reject empty label", () => {
    const result = ColumnDefinitionUpdateRequestBodySchema.safeParse({
      label: "",
    });
    expect(result.success).toBe(false);
  });
});

// ── Update response ──────────────────────────────────────────────────

describe("ColumnDefinitionUpdateResponsePayloadSchema", () => {
  it("should accept a valid update response", () => {
    const result = ColumnDefinitionUpdateResponsePayloadSchema.safeParse({
      columnDefinition: validColumnDefinition,
      revalidation: { pendingEntityIds: [] },
    });
    expect(result.success).toBe(true);
  });

  // #1349: the caller hears which entities a scale change didn't re-check.
  it("requires the revalidation report", () => {
    const result = ColumnDefinitionUpdateResponsePayloadSchema.safeParse({
      columnDefinition: validColumnDefinition,
    });
    expect(result.success).toBe(false);
  });
});

// ── system field guardrails ──────────────────────────────────────────

describe("ColumnDefinition write contracts reject client-supplied `system`", () => {
  it("CreateRequestBody rejects a client-supplied system flag", () => {
    const res = ColumnDefinitionCreateRequestBodySchema.strict().safeParse({
      key: "foo",
      label: "Foo",
      type: "string",
      system: true,
    });
    expect(res.success).toBe(false);
  });

  it("UpdateRequestBody rejects a client-supplied system flag", () => {
    const res = ColumnDefinitionUpdateRequestBodySchema.strict().safeParse({
      label: "Foo",
      system: true,
    });
    expect(res.success).toBe(false);
  });

  it("ColumnDefinitionSchema exposes system on reads", () => {
    const shape = ColumnDefinitionSchema.shape;
    expect(shape.system).toBeDefined();
  });
});

describe("ColumnDefinitionGetResponsePayloadSchema capabilities (#688)", () => {
  it("rejects a row without capabilities", () => {
    expect(
      ColumnDefinitionGetResponsePayloadSchema.safeParse({
        columnDefinition: validColumnDefinition,
      }).success
    ).toBe(false);
  });
});

describe("number scale and unit (#1349)", () => {
  const number = { key: "rent", label: "Rent", type: "number" as const };

  it("defaults scale and unit to null on create", () => {
    const parsed = ColumnDefinitionCreateRequestBodySchema.parse(number);
    expect(parsed).toMatchObject({
      scale: null,
      unitCurrency: null,
      unitBuiltin: null,
      unitOrgUnitId: null,
    });
  });

  it("accepts a rate: a currency per built-in unit, with a scale", () => {
    const parsed = ColumnDefinitionCreateRequestBodySchema.parse({
      ...number,
      scale: 2,
      unitCurrency: "USD",
      unitBuiltin: "sqft",
    });
    expect(parsed.unitCurrency).toBe("USD");
    expect(parsed.unitBuiltin).toBe("sqft");
  });

  it("refuses an unknown currency or built-in, and a scale past 12", () => {
    for (const extra of [
      { unitCurrency: "XYZ" },
      { unitBuiltin: "furlong" },
      { scale: 13 },
      { scale: 1.5 },
    ]) {
      expect(
        ColumnDefinitionCreateRequestBodySchema.safeParse({
          ...number,
          ...extra,
        }).success
      ).toBe(false);
    }
  });

  it("keeps scale and unit to number columns", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      key: "name",
      label: "Name",
      type: "string",
      scale: 2,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["scale"]);
  });

  it("refuses a canonical format on a number column", () => {
    const result = ColumnDefinitionCreateRequestBodySchema.safeParse({
      ...number,
      canonicalFormat: "$#,##0.00",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["canonicalFormat"]);
  });

  it("allows one named unit, not both kinds", () => {
    expect(
      ColumnDefinitionUpdateRequestBodySchema.safeParse({
        unitBuiltin: "sqft",
        unitOrgUnitId: "u1",
      }).success
    ).toBe(false);
    expect(
      ColumnDefinitionUpdateRequestBodySchema.safeParse({ scale: 3 }).success
    ).toBe(true);
  });
});
