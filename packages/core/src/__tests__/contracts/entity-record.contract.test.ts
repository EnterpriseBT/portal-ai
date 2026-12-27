import {
  ResolvedColumnSchema,
  EntityRecordCreateRequestBodySchema,
  EntityRecordCreateResponsePayloadSchema,
  EntityRecordImportRequestBodySchema,
} from "../../contracts/entity-record.contract.js";

// ── Helpers ──────────────────────────────────────────────────────────

const validRecord = {
  id: "rec-1",
  organizationId: "org-1",
  connectorEntityId: "ce-1",
  data: { name: "Alice" },
  normalizedData: { name: "Alice" },
  sourceId: "src-1",
  checksum: "abc123",
  syncedAt: Date.now(),
  validationErrors: null,
  isValid: true,
  created: Date.now(),
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

// ── ResolvedColumnSchema ────────────────────────────────────

describe("ResolvedColumnSchema", () => {
  it("should accept all fields including normalizedKey and format", () => {
    const result = ResolvedColumnSchema.safeParse({
      key: "name",
      label: "Name",
      type: "string",
      normalizedKey: "name",
      required: true,
      enumValues: null,
      defaultValue: null,
      format: null,
      validationPattern: null,
      canonicalFormat: null,
    });
    expect(result.success).toBe(true);
  });

  it("should accept non-null enumValues, defaultValue, and format", () => {
    const result = ResolvedColumnSchema.safeParse({
      key: "status",
      label: "Status",
      type: "enum",
      normalizedKey: "account_status",
      required: false,
      enumValues: ["active", "inactive"],
      defaultValue: "active",
      format: "lowercase",
      validationPattern: null,
      canonicalFormat: null,
    });
    expect(result.success).toBe(true);
  });

  it("should reject payload missing required field", () => {
    const result = ResolvedColumnSchema.safeParse({
      key: "name",
      label: "Name",
      type: "string",
      normalizedKey: "name",
      enumValues: null,
      defaultValue: null,
      format: null,
      validationPattern: null,
      canonicalFormat: null,
    });
    // missing 'required'
    expect(result.success).toBe(false);
  });

  it("should reject payload missing normalizedKey", () => {
    const result = ResolvedColumnSchema.safeParse({
      key: "name",
      label: "Name",
      type: "string",
      required: true,
      enumValues: null,
      defaultValue: null,
      format: null,
      validationPattern: null,
      canonicalFormat: null,
    });
    expect(result.success).toBe(false);
  });
});

// ── EntityRecordCreateRequestBodySchema ──────────────────────────────

describe("EntityRecordCreateRequestBodySchema", () => {
  it("should accept normalizedData only", () => {
    const result = EntityRecordCreateRequestBodySchema.safeParse({
      normalizedData: { name: "Alice" },
    });
    expect(result.success).toBe(true);
  });

  it("should accept normalizedData with sourceId", () => {
    const result = EntityRecordCreateRequestBodySchema.safeParse({
      normalizedData: { name: "Alice" },
      sourceId: "custom-123",
    });
    expect(result.success).toBe(true);
  });

  it("should reject empty body", () => {
    const result = EntityRecordCreateRequestBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

// ── EntityRecordCreateResponsePayloadSchema ──────────────────────────

describe("EntityRecordCreateResponsePayloadSchema", () => {
  it("should validate full record shape", () => {
    const result = EntityRecordCreateResponsePayloadSchema.safeParse({
      record: validRecord,
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing record", () => {
    const result = EntityRecordCreateResponsePayloadSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe("EntityRecordImportRequestBodySchema (#1449)", () => {
  const row = (sourceId: string, n = 1) => ({
    data: { n },
    normalizedData: { n },
    sourceId,
    checksum: `c-${sourceId}-${n}`,
  });

  it("accepts distinct keys, including near-miss ones", () => {
    const result = EntityRecordImportRequestBodySchema.safeParse({
      records: [row("a"), row("a "), row("A")],
    });
    expect(result.success).toBe(true);
  });

  it("accepts an exact copy of a row", () => {
    const result = EntityRecordImportRequestBodySchema.safeParse({
      records: [row("a"), row("b"), row("a")],
    });
    expect(result.success).toBe(true);
  });

  it("refuses a key given two different rows, naming the key and both rows", () => {
    const result = EntityRecordImportRequestBodySchema.safeParse({
      records: [row("dup-1", 1), row("b"), row("dup-1", 2)],
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toHaveLength(1);
    expect(result.error.issues[0].path).toEqual(["records", 2, "sourceId"]);
    expect(result.error.issues[0].message).toBe(
      '"dup-1" repeats records.0 with different values'
    );
  });

  it("refuses rows that share a checksum but differ in data", () => {
    const first = row("k");
    const result = EntityRecordImportRequestBodySchema.safeParse({
      records: [first, { ...first, normalizedData: { n: 9 } }],
    });
    expect(result.success).toBe(false);
  });

  it("reports each conflicting repeat, skipping exact copies", () => {
    const result = EntityRecordImportRequestBodySchema.safeParse({
      records: [row("k", 1), row("k", 1), row("k", 2), row("k", 3)],
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.map((i) => i.path)).toEqual([
      ["records", 2, "sourceId"],
      ["records", 3, "sourceId"],
    ]);
  });
});
