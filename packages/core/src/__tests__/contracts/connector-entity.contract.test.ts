import {
  ConnectorEntityListRequestQuerySchema,
  ConnectorEntityListResponsePayloadSchema,
  ConnectorEntityGetResponsePayloadSchema,
  ConnectorEntityCreateRequestBodySchema,
  ConnectorEntityCreateResponsePayloadSchema,
  ConnectorEntityKeysInUseRequestBodySchema,
  CONNECTOR_ENTITY_KEYS_IN_USE_MAX,
} from "../../contracts/connector-entity.contract.js";

// #688: list and get rows carry the caller's capabilities.
const CAPS = { read: true, write: true, delete: false };

// ── Helpers ──────────────────────────────────────────────────────────

const validConnectorEntity = {
  id: "ce-1",
  organizationId: "org-1",
  connectorInstanceId: "ci-1",
  key: "contacts",
  label: "Contacts",
  created: Date.now(),
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

describe("ConnectorEntityListRequestQuerySchema", () => {
  it("#829: accepts capability=write and nothing else", () => {
    expect(
      ConnectorEntityListRequestQuerySchema.parse({ capability: "write" })
        .capability
    ).toBe("write");
    expect(
      ConnectorEntityListRequestQuerySchema.safeParse({ capability: "delete" })
        .success
    ).toBe(false);
  });

  it("should accept a valid query with connectorInstanceId", () => {
    const result = ConnectorEntityListRequestQuerySchema.safeParse({
      connectorInstanceId: "ci-1",
    });
    expect(result.success).toBe(true);
  });

  it("should apply pagination defaults", () => {
    const result = ConnectorEntityListRequestQuerySchema.parse({
      connectorInstanceId: "ci-1",
    });
    expect(result.limit).toBe(20);
    expect(result.offset).toBe(0);
    expect(result.sortBy).toBe("created");
    expect(result.sortOrder).toBe("asc");
  });

  it("should accept a query without connectorInstanceId", () => {
    const result = ConnectorEntityListRequestQuerySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("should cap limit at 100", () => {
    const result = ConnectorEntityListRequestQuerySchema.parse({
      limit: "999",
    });
    expect(result.limit).toBe(100);
  });

  it("should accept search, sortBy, and sortOrder", () => {
    const result = ConnectorEntityListRequestQuerySchema.parse({
      connectorInstanceId: "ci-1",
      search: "contacts",
      sortBy: "key",
      sortOrder: "desc",
    });
    expect(result.search).toBe("contacts");
    expect(result.sortBy).toBe("key");
    expect(result.sortOrder).toBe("desc");
  });
});

describe("ConnectorEntityListResponsePayloadSchema", () => {
  it("should accept a valid response payload", () => {
    const result = ConnectorEntityListResponsePayloadSchema.safeParse({
      total: 1,
      limit: 20,
      offset: 0,
      connectorEntities: [{ ...validConnectorEntity, capabilities: CAPS }],
    });
    expect(result.success).toBe(true);
  });

  it("should accept an empty array", () => {
    const result = ConnectorEntityListResponsePayloadSchema.safeParse({
      total: 0,
      limit: 20,
      offset: 0,
      connectorEntities: [],
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing pagination fields", () => {
    const result = ConnectorEntityListResponsePayloadSchema.safeParse({
      connectorEntities: [],
    });
    expect(result.success).toBe(false);
  });
});

describe("ConnectorEntityGetResponsePayloadSchema", () => {
  it("should accept a valid get response", () => {
    const result = ConnectorEntityGetResponsePayloadSchema.safeParse({
      connectorEntity: { ...validConnectorEntity, capabilities: CAPS },
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing connectorEntity", () => {
    const result = ConnectorEntityGetResponsePayloadSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe("ConnectorEntityCreateRequestBodySchema", () => {
  it("should accept a valid create body", () => {
    const result = ConnectorEntityCreateRequestBodySchema.safeParse({
      connectorInstanceId: "ci-1",
      key: "contacts",
      label: "Contacts",
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing connectorInstanceId", () => {
    const result = ConnectorEntityCreateRequestBodySchema.safeParse({
      key: "contacts",
      label: "Contacts",
    });
    expect(result.success).toBe(false);
  });

  it("should reject missing key", () => {
    const result = ConnectorEntityCreateRequestBodySchema.safeParse({
      connectorInstanceId: "ci-1",
      label: "Contacts",
    });
    expect(result.success).toBe(false);
  });

  it("should reject invalid key format", () => {
    const result = ConnectorEntityCreateRequestBodySchema.safeParse({
      connectorInstanceId: "ci-1",
      key: "Invalid-Key",
      label: "Contacts",
    });
    expect(result.success).toBe(false);
  });

  it("should reject empty label", () => {
    const result = ConnectorEntityCreateRequestBodySchema.safeParse({
      connectorInstanceId: "ci-1",
      key: "contacts",
      label: "",
    });
    expect(result.success).toBe(false);
  });
});

describe("ConnectorEntityCreateResponsePayloadSchema", () => {
  it("should accept a valid create response", () => {
    const result = ConnectorEntityCreateResponsePayloadSchema.safeParse({
      connectorEntity: validConnectorEntity,
    });
    expect(result.success).toBe(true);
  });
});

describe("ConnectorEntityGetResponsePayloadSchema capabilities (#688)", () => {
  it("rejects a row without capabilities", () => {
    expect(
      ConnectorEntityGetResponsePayloadSchema.safeParse({
        connectorEntity: validConnectorEntity,
      }).success
    ).toBe(false);
  });
});

describe("ConnectorEntityKeysInUseRequestBodySchema (#1480)", () => {
  const parse = (body: unknown) =>
    ConnectorEntityKeysInUseRequestBodySchema.safeParse(body);

  it("accepts a list of keys, with or without numbered variants", () => {
    expect(parse({ keys: ["sheet1", "q3_sales"] }).success).toBe(true);
    expect(parse({ keys: ["sheet1"], includeNumbered: true }).success).toBe(
      true
    );
  });

  it("refuses an empty list and one over the cap", () => {
    expect(parse({ keys: [] }).success).toBe(false);
    const keys = Array.from(
      { length: CONNECTOR_ENTITY_KEYS_IN_USE_MAX + 1 },
      (_, i) => `k${i}`
    );
    expect(parse({ keys }).success).toBe(false);
  });

  it("refuses a key that breaks the key rules, and an unknown field", () => {
    expect(parse({ keys: ["Not A Key"] }).success).toBe(false);
    expect(parse({ keys: ["k".repeat(59)] }).success).toBe(false);
    expect(parse({ keys: ["sheet1"], extra: true }).success).toBe(false);
  });
});
