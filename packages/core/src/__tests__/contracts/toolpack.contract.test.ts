import {
  generateSigningSecret,
  SigningSecretSchema,
  ToolpackSchema,
  ToolpackListRequestQuerySchema,
  ToolpackListResponsePayloadSchema,
  ToolpackGetResponsePayloadSchema,
  RegisterToolpackBodySchema,
  UpdateToolpackBodySchema,
} from "../../contracts/toolpack.contract.js";

// #688: list and get rows carry the caller's capabilities.
const CAPS = { read: true, write: true, delete: false };

const VALID_BUILTIN = {
  id: "builtin:data_query",
  kind: "builtin" as const,
  slug: "data_query",
  name: "Data Query",
  description: "Run SQL queries and visualize results.",
  iconSlug: "Database",
  tools: [
    {
      name: "sql_query",
      description: "Execute a SQL query.",
      parameterSchema: {
        type: "object",
        properties: { sql: { type: "string" } },
        required: ["sql"],
      },
    },
  ],
};

const VALID_CUSTOM = {
  id: "otp-1",
  kind: "custom" as const,
  slug: "customer_intel",
  name: "customer_intel",
  description: "External customer intelligence calls.",
  iconSlug: "Extension",
  tools: [
    {
      name: "lookup_company",
      description: "Look up a company by domain.",
      parameterSchema: {
        type: "object",
        properties: { domain: { type: "string" } },
      },
    },
  ],
  endpoints: {
    schema: "https://example.com/schema",
    runtime: "https://example.com/runtime",
  },
  authHeadersStatus: { has: false },
  signingSecretStatus: { has: true },
  schemaFetchedAt: Date.now(),
  metadataFetchedAt: null,
};

describe("ToolpackSchema", () => {
  // Case 11
  it("parses a valid built-in record", () => {
    const result = ToolpackSchema.safeParse(VALID_BUILTIN);
    expect(result.success).toBe(true);
  });

  // Case 12
  it("rejects records missing the kind field", () => {
    const { kind: _kind, ...withoutKind } = VALID_BUILTIN;
    const result = ToolpackSchema.safeParse(withoutKind);
    expect(result.success).toBe(false);
  });

  // Case 13
  it("rejects unknown kind values", () => {
    const result = ToolpackSchema.safeParse({
      ...VALID_BUILTIN,
      kind: "future",
    });
    expect(result.success).toBe(false);
  });
});

describe("ToolpackListResponsePayloadSchema", () => {
  // Case 14
  it("accepts an array of records and a numeric total", () => {
    const result = ToolpackListResponsePayloadSchema.safeParse({
      toolpacks: [{ ...VALID_BUILTIN, capabilities: CAPS }],
      total: 1,
    });
    expect(result.success).toBe(true);
  });

  // Case 16
  it("accepts an empty array", () => {
    const result = ToolpackListResponsePayloadSchema.safeParse({
      toolpacks: [],
      total: 0,
    });
    expect(result.success).toBe(true);
  });

  it("rejects when total is missing", () => {
    const result = ToolpackListResponsePayloadSchema.safeParse({
      toolpacks: [],
    });
    expect(result.success).toBe(false);
  });
});

describe("ToolpackGetResponsePayloadSchema", () => {
  it("accepts a valid get response", () => {
    const result = ToolpackGetResponsePayloadSchema.safeParse({
      toolpack: { ...VALID_BUILTIN, capabilities: CAPS },
    });
    expect(result.success).toBe(true);
  });
});

describe("ToolpackSchema (custom arm)", () => {
  // Case 68
  it("accepts a kind: 'custom' record", () => {
    const result = ToolpackSchema.safeParse(VALID_CUSTOM);
    expect(result.success).toBe(true);
  });

  // Case 69
  it("rejects a custom record without endpoints", () => {
    const { endpoints: _e, ...withoutEndpoints } = VALID_CUSTOM;
    const result = ToolpackSchema.safeParse(withoutEndpoints);
    expect(result.success).toBe(false);
  });
});

describe("RegisterToolpackBodySchema", () => {
  // Case 70
  it("accepts a minimal payload", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: {
        schema: "https://example.com/schema",
        runtime: "https://example.com/runtime",
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects malformed name", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "Bad Name",
      endpoints: {
        schema: "https://example.com/schema",
        runtime: "https://example.com/runtime",
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects malformed endpoint URL", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: {
        schema: "not-a-url",
        runtime: "https://example.com/runtime",
      },
    });
    expect(result.success).toBe(false);
  });

  it("accepts an optional metadata endpoint and authHeaders", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      description: "x",
      endpoints: {
        schema: "https://example.com/schema",
        runtime: "https://example.com/runtime",
        metadata: "https://example.com/metadata",
      },
      authHeaders: { "X-Api-Key": "secret" },
    });
    expect(result.success).toBe(true);
  });
});

describe("UpdateToolpackBodySchema", () => {
  // Case 71
  it("rejects an empty object", () => {
    const result = UpdateToolpackBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });

  // #615: null clears the description (an empty string is still refused).
  it("accepts null as a description clear, and still refuses an empty string", () => {
    expect(
      UpdateToolpackBodySchema.safeParse({ description: null }).success
    ).toBe(true);
    expect(
      UpdateToolpackBodySchema.safeParse({ description: "" }).success
    ).toBe(false);
  });

  // Case 72
  it("accepts a partial subset", () => {
    expect(
      UpdateToolpackBodySchema.safeParse({ description: "new" }).success
    ).toBe(true);
    expect(
      UpdateToolpackBodySchema.safeParse({
        endpoints: {
          schema: "https://example.com/s",
          runtime: "https://example.com/r",
        },
      }).success
    ).toBe(true);
  });
});

describe("SigningSecretSchema (#911)", () => {
  const generated = generateSigningSecret;
  const ENDPOINTS = {
    schema: "https://example.com/schema",
    runtime: "https://example.com/runtime",
  };

  it("generates 32 random bytes, different on each call", () => {
    const a = generateSigningSecret();
    expect(a).not.toBe(generateSigningSecret());
    const body = a.slice("whsec_".length);
    const decoded = atob(body.replace(/-/g, "+").replace(/_/g, "/") + "=");
    expect(decoded).toHaveLength(32);
  });

  it("accepts a generated secret", () => {
    for (let i = 0; i < 20; i++) {
      expect(SigningSecretSchema.safeParse(generated()).success).toBe(true);
    }
  });

  it.each([
    ["no prefix", "A".repeat(43)],
    ["42 characters", `whsec_${"A".repeat(42)}`],
    ["44 characters", `whsec_${"A".repeat(44)}`],
    ["a non-base64url character", `whsec_${"A".repeat(42)}+`],
    ["a slash", `whsec_${"A".repeat(42)}/`],
    ["an empty string", ""],
  ])("rejects %s", (_label, value) => {
    expect(SigningSecretSchema.safeParse(value).success).toBe(false);
  });

  it("the register body accepts a valid signingSecret", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: ENDPOINTS,
      signingSecret: generated(),
    });
    expect(result.success).toBe(true);
  });

  it("the register body rejects a malformed signingSecret on that field", () => {
    const result = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: ENDPOINTS,
      signingSecret: "whsec_short",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["signingSecret"]);
  });

  it("the register body still accepts no signingSecret", () => {
    expect(
      RegisterToolpackBodySchema.safeParse({
        name: "customer_intel",
        endpoints: ENDPOINTS,
      }).success
    ).toBe(true);
  });

  it("the update body refuses signingSecret (strict)", () => {
    expect(
      UpdateToolpackBodySchema.safeParse({ signingSecret: generated() }).success
    ).toBe(false);
  });
});

describe("ToolpackListRequestQuerySchema", () => {
  // Case 15
  it("rejects unknown kind values", () => {
    const result = ToolpackListRequestQuerySchema.safeParse({
      kind: "garbage",
    });
    expect(result.success).toBe(false);
  });

  it("accepts builtin and custom kind values", () => {
    expect(
      ToolpackListRequestQuerySchema.safeParse({ kind: "builtin" }).success
    ).toBe(true);
    expect(
      ToolpackListRequestQuerySchema.safeParse({ kind: "custom" }).success
    ).toBe(true);
  });

  it("accepts a search string", () => {
    const result = ToolpackListRequestQuerySchema.safeParse({
      search: "correl",
    });
    expect(result.success).toBe(true);
  });

  it("accepts an empty query object", () => {
    expect(ToolpackListRequestQuerySchema.safeParse({}).success).toBe(true);
  });
});

describe("ToolpackEndpointsSchema URL refinement (phase 6)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  // Case 148
  it("rejects http URLs in production but accepts http://localhost in non-production", () => {
    process.env.NODE_ENV = "production";
    const prodResult = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: {
        schema: "http://example.com/schema",
        runtime: "http://example.com/runtime",
      },
    });
    expect(prodResult.success).toBe(false);
    if (!prodResult.success) {
      const codes = prodResult.error.issues
        .map((i) => (i as { params?: { code?: string } }).params?.code)
        .filter(Boolean);
      expect(codes).toContain("TOOLPACK_URL_NOT_HTTPS");
    }

    process.env.NODE_ENV = "development";
    const devResult = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: {
        schema: "http://localhost:4100/schema",
        runtime: "http://localhost:4100/runtime",
      },
    });
    expect(devResult.success).toBe(true);

    // #1275: a private literal is the install's allow-list to decide (the
    // API refuses an unlisted one); the metadata address is refused here.
    process.env.NODE_ENV = "production";
    expect(
      RegisterToolpackBodySchema.safeParse({
        name: "customer_intel",
        endpoints: {
          schema: "https://10.0.0.5/schema",
          runtime: "https://10.0.0.5/runtime",
        },
      }).success
    ).toBe(true);
    const privateIp = RegisterToolpackBodySchema.safeParse({
      name: "customer_intel",
      endpoints: {
        schema: "https://169.254.169.254/schema",
        runtime: "https://169.254.169.254/runtime",
      },
    });
    expect(privateIp.success).toBe(false);
    if (!privateIp.success) {
      const codes = privateIp.error.issues
        .map((i) => (i as { params?: { code?: string } }).params?.code)
        .filter(Boolean);
      expect(codes).toContain("TOOLPACK_URL_PRIVATE_HOST");
    }
  });
});

describe("ToolpackGetResponsePayloadSchema capabilities (#688)", () => {
  it("rejects a row without capabilities", () => {
    expect(
      ToolpackGetResponsePayloadSchema.safeParse({ toolpack: VALID_BUILTIN })
        .success
    ).toBe(false);
  });
});

// #914: the name rule has readable messages; Zod's default printed the raw
// regex ("Invalid string: must match pattern /^[a-z]…/") in the dialogs and
// the API's 400.
describe("toolpack name messages (#914)", () => {
  const ENDPOINTS = {
    schema: "https://example.com/schema",
    runtime: "https://example.com/runtime",
  };
  const firstNameMessage = (
    schema: typeof RegisterToolpackBodySchema | typeof UpdateToolpackBodySchema,
    name: string
  ) => {
    const result = schema.safeParse({ name, endpoints: ENDPOINTS });
    if (result.success) return null;
    return result.error.issues.find((i) => i.path[0] === "name")?.message;
  };

  it.each([
    ["register", RegisterToolpackBodySchema],
    ["update", UpdateToolpackBodySchema],
  ] as const)(
    "%s: empty, invalid and too-long names read plainly",
    (_l, schema) => {
      expect(firstNameMessage(schema, "")).toBe("Name is required");
      const pattern =
        "Name must start with a lowercase letter and use only lowercase letters, digits and underscores";
      expect(firstNameMessage(schema, "Bad Name")).toBe(pattern);
      expect(firstNameMessage(schema, "9pack")).toBe(pattern);
      expect(firstNameMessage(schema, "a".repeat(64))).toBe(
        "Name must be 63 characters or fewer"
      );
      expect(firstNameMessage(schema, "customer_intel")).toBeNull();
      expect(firstNameMessage(schema, "a".repeat(63))).toBeNull();
    }
  );

  it("never surfaces the raw pattern", () => {
    for (const name of ["", "Bad Name", "9pack", "a".repeat(64)]) {
      const message = firstNameMessage(RegisterToolpackBodySchema, name) ?? "";
      expect(message).not.toMatch(/Invalid string|\/\^/);
    }
  });
});
