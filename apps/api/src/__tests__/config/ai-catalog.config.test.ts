/**
 * AI model catalog config (#1176): connections, catalog and BYO policy from
 * the env, the capability floor, alias and retirement rules, and the boot
 * guard that collects every problem. `resolveAiConfig` takes its env and its
 * clock explicitly, so no case needs a module reload.
 */

import { describe, it, expect, afterEach, beforeEach } from "@jest/globals";

import {
  AI_MODEL_ROLES,
  BUILTIN_AI_MODELS,
  type AiConnectionType,
} from "@portalai/core/registries";

import {
  orgEntriesForProvider,
  orgEntriesForRole,
  AGENT_MIN_CONTEXT_TOKENS,
  CHART_CODEGEN_MIN_CONTEXT_TOKENS,
  DEFAULT_CATALOG,
  aliasProblem,
  checkCapabilityFloor,
  entriesForRole,
  entryConnection,
  getAiConfig,
  isRetired,
  resolveAiConfig,
  roleEntry,
  setAiConfigForTesting,
  servingForSelection,
  type OrgAccountContext,
  setTierModelWarnerForTesting,
  tierEntriesForRole,
  type AiCapabilities,
  type AiCatalogEntry,
  type AiConfigEnv,
} from "../../config/ai-catalog.config.js";
import { AiModelConfigError } from "../../config/ai-models.config.js";

const NOW = Date.UTC(2026, 11, 8, 12);
const HAIKU = "claude-haiku-4-5-20251001";

const FULL: AiCapabilities = {
  tools: true,
  streaming: true,
  structuredOutput: "native",
  contextTokens: 128_000,
  reasoning: false,
};

const entry = (
  over: Partial<AiCatalogEntry> & Pick<AiCatalogEntry, "id" | "connection">
): AiCatalogEntry => ({
  model: over.id,
  displayName: over.id,
  roles: [...AI_MODEL_ROLES],
  capabilities: FULL,
  byoOnly: false,
  ...over,
});

/** A catalog whose entries serve every role, with a role default for each. */
const TWO_CONNECTIONS: AiConfigEnv = {
  VLLM_KEY: "vllm-secret",
  AI_CONNECTIONS: JSON.stringify([
    {
      id: "vllm",
      type: "openai-compatible",
      baseURL: "http://vllm.internal:8000/v1",
      apiKeyEnv: "VLLM_KEY",
    },
    { id: "aws", type: "bedrock", region: "us-east-1" },
  ]),
  AI_MODEL_CATALOG: JSON.stringify([
    entry({
      id: "llama",
      connection: "vllm",
      model: "meta-llama/Llama-3.3-70B-Instruct",
    }),
    entry({
      id: "qwen",
      connection: "vllm",
      model: "Qwen/Qwen2.5-72B-Instruct",
      capabilities: { ...FULL, structuredOutput: "json" },
    }),
    entry({
      id: "claude-bedrock",
      connection: "aws",
      model: "us.anthropic.claude-sonnet-4-6",
    }),
  ]),
  AI_MODEL_AGENT: "llama",
  AI_MODEL_CHART_CODEGEN: "llama",
  AI_MODEL_SPREADSHEET_INTERPRET: "qwen",
  AI_MODEL_API_FIELD_CLASSIFIER: "qwen",
  AI_MODEL_API_TRANSFORM_SUGGESTER: "claude-bedrock",
  AI_MODEL_VIEW_FILTER_SUGGESTER: "claude-bedrock",
};

function problemsOf(env: AiConfigEnv, now = NOW): string {
  try {
    resolveAiConfig(env, now);
  } catch (err) {
    expect(err).toBeInstanceOf(AiModelConfigError);
    return (err as Error).message;
  }
  throw new Error("expected resolveAiConfig to refuse");
}

const withCatalog = (entries: AiCatalogEntry[], extra: AiConfigEnv = {}) => ({
  AI_MODEL_CATALOG: JSON.stringify(entries),
  ...extra,
});

afterEach(() => setAiConfigForTesting(undefined));

describe("default config (case 1)", () => {
  it.each([
    ["unset", {}],
    ["empty", { AI_CONNECTIONS: "", AI_MODEL_CATALOG: "", AI_BYO_POLICY: "" }],
    [
      "none",
      {
        AI_CONNECTIONS: "none",
        AI_MODEL_CATALOG: " none ",
        AI_BYO_POLICY: "none",
      },
    ],
  ])("%s → the implicit Anthropic connection and today's models", (_, env) => {
    const { config, warnings } = resolveAiConfig(env, NOW);
    expect(warnings).toEqual([]);
    expect([...config.connections.values()]).toEqual([
      { id: "anthropic", type: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" },
    ]);
    expect(config.catalog).toBe(DEFAULT_CATALOG);
    expect(config.roleDefaults).toEqual({
      agent: "claude-sonnet-4-6",
      chart_codegen: "claude-opus-4-8",
      spreadsheet_interpret: HAIKU,
      api_field_classifier: HAIKU,
      api_transform_suggester: HAIKU,
      view_filter_suggester: HAIKU,
    });
    expect(config.byoPolicy).toEqual({ enabled: false, connectionTypes: [] });
    expect(config.promptCaching).toBe(true);
  });

  it("boots without ANTHROPIC_API_KEY: the implicit connection's secret isn't checked", () => {
    expect(() =>
      resolveAiConfig({ ANTHROPIC_API_KEY: undefined }, NOW)
    ).not.toThrow();
  });

  it("carries ANTHROPIC_BASE_URL onto the implicit connection", () => {
    const { config } = resolveAiConfig(
      { ANTHROPIC_BASE_URL: "https://gateway.example/v1" },
      NOW
    );
    expect(config.connections.get("anthropic")).toMatchObject({
      baseURL: "https://gateway.example/v1",
    });
  });

  it("serves today's models with their display names and the anthropic connection", () => {
    const config = resolveAiConfig({}, NOW).config;
    expect(roleEntry("agent", config)).toMatchObject({
      model: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
    });
    expect(roleEntry("view_filter_suggester", config).displayName).toBe(
      "Claude Haiku 4.5"
    );
    for (const role of AI_MODEL_ROLES) {
      expect(entryConnection(roleEntry(role, config), config).type).toBe(
        "anthropic"
      );
    }
  });

  it("changes only the overridden role", () => {
    const base = resolveAiConfig({}, NOW).config;
    const config = resolveAiConfig(
      { AI_MODEL_VIEW_FILTER_SUGGESTER: "claude-opus-4-8" },
      NOW
    ).config;
    for (const role of AI_MODEL_ROLES) {
      expect(config.roleDefaults[role]).toBe(
        role === "view_filter_suggester"
          ? "claude-opus-4-8"
          : base.roleDefaults[role]
      );
    }
  });

  it("reads the process config once and serves a test config when set", () => {
    const config = resolveAiConfig(TWO_CONNECTIONS, NOW).config;
    setAiConfigForTesting(config);
    expect(getAiConfig()).toBe(config);
    expect(roleEntry("agent").id).toBe("llama");
  });
});

describe("a multi-connection catalog (case 2)", () => {
  it("resolves, keeping the implicit connection beside the explicit ones", () => {
    const { config, warnings } = resolveAiConfig(TWO_CONNECTIONS, NOW);
    expect(warnings).toEqual([]);
    expect([...config.connections.keys()].sort()).toEqual([
      "anthropic",
      "aws",
      "vllm",
    ]);
    expect(entryConnection(roleEntry("agent", config), config).type).toBe(
      "openai-compatible"
    );
    expect(
      entryConnection(roleEntry("view_filter_suggester", config), config).type
    ).toBe("bedrock");
  });

  it("lists several entries per role", () => {
    const config = resolveAiConfig(TWO_CONNECTIONS, NOW).config;
    for (const role of AI_MODEL_ROLES) {
      expect(entriesForRole(role, NOW, config).map((e) => e.id)).toEqual([
        "llama",
        "qwen",
        "claude-bedrock",
      ]);
    }
  });

  it("lets an explicit connection take the anthropic id", () => {
    const { config } = resolveAiConfig(
      {
        GATEWAY_KEY: "k",
        AI_CONNECTIONS: JSON.stringify([
          { id: "anthropic", type: "anthropic", apiKeyEnv: "GATEWAY_KEY" },
        ]),
      },
      NOW
    );
    expect(config.connections.get("anthropic")).toEqual({
      id: "anthropic",
      type: "anthropic",
      apiKeyEnv: "GATEWAY_KEY",
    });
  });
});

describe("problems (case 3)", () => {
  it.each(["AI_CONNECTIONS", "AI_MODEL_CATALOG", "AI_BYO_POLICY"])(
    "1. refuses %s that isn't JSON",
    (variable) => {
      expect(problemsOf({ [variable]: "[{" })).toContain(
        `${variable} is not valid JSON.`
      );
    }
  );

  it("1. refuses a schema failure, naming the variable and the path", () => {
    const message = problemsOf({
      AI_CONNECTIONS: JSON.stringify([{ id: "x", type: "openai-compatible" }]),
    });
    expect(message).toMatch(/AI_CONNECTIONS is invalid at 0\.baseURL/);
  });

  it("1. a refused AI_CONNECTIONS adds no line per entry naming its connections", () => {
    const message = problemsOf({
      ...TWO_CONNECTIONS,
      AI_CONNECTIONS: JSON.stringify([
        { id: "vllm", type: "openai-compatible" },
      ]),
    });
    expect(message).toMatch(/AI_CONNECTIONS is invalid at 0\.baseURL/);
    expect(message).not.toMatch(/doesn't define/);
  });

  it("1. refuses an unknown key (strict)", () => {
    expect(
      problemsOf({
        AI_CONNECTIONS: JSON.stringify([
          {
            id: "x",
            type: "bedrock",
            region: "us-east-1",
            apiKey: "inline-secret",
          },
        ]),
      })
    ).toMatch(/AI_CONNECTIONS is invalid at 0/);
  });

  describe("a BYO policy the catalog can't serve (#1181)", () => {
    const policy = (...connectionTypes: string[]) =>
      JSON.stringify({ enabled: true, connectionTypes });

    it("refuses a type no catalog model runs on, since its keys could serve nothing", () => {
      expect(
        problemsOf({ AI_BYO_POLICY: policy("anthropic", "openai") })
      ).toMatch(
        /AI_BYO_POLICY allows "openai", but no model in the catalog runs on an openai connection/
      );
    });

    it("accepts the hosted service's value on the built-in catalog", () => {
      const { config, warnings } = resolveAiConfig(
        { AI_BYO_POLICY: policy("anthropic") },
        NOW
      );
      expect(config.byoPolicy.connectionTypes).toEqual(["anthropic"]);
      expect(warnings.filter((w) => w.includes("AI_BYO_POLICY"))).toEqual([]);
    });

    it("accepts each type a catalog entry's connection has", () => {
      expect(() =>
        resolveAiConfig(
          {
            ...TWO_CONNECTIONS,
            AI_BYO_POLICY: policy("bedrock", "openai-compatible"),
          },
          NOW
        )
      ).not.toThrow();
    });

    it("warns when every model on an allowed type is deprecated", () => {
      const { warnings } = resolveAiConfig(
        {
          ...TWO_CONNECTIONS,
          AI_MODEL_CATALOG: JSON.stringify([
            ...JSON.parse(TWO_CONNECTIONS.AI_MODEL_CATALOG!),
            entry({
              id: "old-bedrock",
              connection: "aws",
              model: "us.anthropic.claude-old",
              byoOnly: true,
              deprecated: { retiresOn: "2099-01-01" },
            }),
          ]).replace(
            '"id":"claude-bedrock"',
            '"deprecated":{"retiresOn":"2099-01-01"},"id":"claude-bedrock"'
          ),
          AI_MODEL_API_TRANSFORM_SUGGESTER: "qwen",
          AI_MODEL_VIEW_FILTER_SUGGESTER: "qwen",
          AI_BYO_POLICY: policy("bedrock"),
        },
        NOW
      );
      expect(warnings).toContainEqual(
        expect.stringMatching(
          /AI_BYO_POLICY allows "bedrock", but every model on a bedrock connection is deprecated/
        )
      );
    });

    it("adds no line of its own when the catalog itself was refused", () => {
      const message = problemsOf({
        AI_MODEL_CATALOG: "[",
        AI_BYO_POLICY: policy("openai"),
      });
      expect(message).toMatch(/AI_MODEL_CATALOG is not valid JSON/);
      expect(message).not.toMatch(/AI_BYO_POLICY allows/);
    });
  });

  it("1. refuses an enabled BYO policy naming no type", () => {
    expect(
      problemsOf({
        AI_BYO_POLICY: JSON.stringify({ enabled: true, connectionTypes: [] }),
      })
    ).toMatch(/AI_BYO_POLICY is invalid/);
  });

  it("2. refuses duplicate connection and catalog ids", () => {
    const message = problemsOf({
      AI_CONNECTIONS: JSON.stringify([
        { id: "aws", type: "bedrock", region: "us-east-1" },
        { id: "aws", type: "bedrock", region: "eu-west-1" },
      ]),
      ...withCatalog([
        ...DEFAULT_CATALOG,
        entry({ id: "claude-sonnet-4-6", connection: "anthropic" }),
      ]),
    });
    expect(message).toContain(
      'AI_CONNECTIONS lists connection "aws" more than once.'
    );
    expect(message).toContain(
      'AI_MODEL_CATALOG lists model "claude-sonnet-4-6" more than once.'
    );
  });

  it("3. refuses an entry naming an unknown connection", () => {
    expect(
      problemsOf(
        withCatalog([
          ...DEFAULT_CATALOG,
          entry({ id: "m", connection: "nowhere" }),
        ])
      )
    ).toContain(
      'Model "m" names connection "nowhere", which AI_CONNECTIONS doesn\'t define.'
    );
  });

  it("4. refuses half a Bedrock key pair", () => {
    expect(
      problemsOf({
        AWS_ID: "id",
        AI_CONNECTIONS: JSON.stringify([
          {
            id: "aws",
            type: "bedrock",
            region: "us-east-1",
            accessKeyIdEnv: "AWS_ID",
          },
        ]),
      })
    ).toMatch(/must name both accessKeyIdEnv and secretAccessKeyEnv/);
  });

  it.each<[Record<string, string>, string]>([
    [{ id: "az", type: "azure", apiKeyEnv: "AZ_KEY" }, "neither"],
    [
      {
        id: "az",
        type: "azure",
        apiKeyEnv: "AZ_KEY",
        resourceName: "r",
        baseURL: "https://r.openai.azure.com",
      },
      "both",
    ],
  ])(
    "5. refuses an Azure connection with %#: %s of resourceName / baseURL",
    (c) => {
      expect(
        problemsOf({ AZ_KEY: "k", AI_CONNECTIONS: JSON.stringify([c]) })
      ).toContain(
        'Connection "az" must set exactly one of resourceName or baseURL.'
      );
    }
  );

  it('6. refuses structuredOutput "json" off an openai-compatible connection', () => {
    expect(
      problemsOf(
        withCatalog([
          ...DEFAULT_CATALOG,
          entry({
            id: "j",
            connection: "anthropic",
            roles: ["view_filter_suggester"],
            capabilities: { ...FULL, structuredOutput: "json" },
          }),
        ])
      )
    ).toMatch(/Model "j" declares structuredOutput "json"/);
  });

  it("7. refuses an entry below the floor of a role it lists, naming each need", () => {
    expect(
      problemsOf(
        withCatalog([
          ...DEFAULT_CATALOG,
          entry({
            id: "small",
            connection: "anthropic",
            roles: ["agent"],
            capabilities: { ...FULL, tools: false, contextTokens: 8_192 },
          }),
        ])
      )
    ).toContain(
      'Model "small" can\'t serve agent: it needs tool calling, a context of at least 65,536 tokens (declares 8,192).'
    );
  });

  it("8. refuses a recognisable alias", () => {
    expect(
      problemsOf(
        withCatalog([
          ...DEFAULT_CATALOG,
          entry({
            id: "latest",
            connection: "anthropic",
            model: "claude-sonnet-latest",
          }),
        ])
      )
    ).toMatch(/Model "latest": "claude-sonnet-latest" is a moving alias/);
  });

  it("9. refuses an empty override with today's message", () => {
    expect(problemsOf({ AI_MODEL_AGENT: "  " })).toMatch(
      /AI_MODEL_AGENT is set but empty\. Unset it to use the default \(claude-sonnet-4-6\)/
    );
  });

  it("9. refuses an unknown override, naming the variable, the value and every id", () => {
    const message = problemsOf({ AI_MODEL_API_FIELD_CLASSIFIER: "gpt-9" });
    expect(message).toContain('AI_MODEL_API_FIELD_CLASSIFIER is "gpt-9"');
    for (const e of DEFAULT_CATALOG) expect(message).toContain(e.id);
  });

  it("9. refuses a built-in default a configured catalog no longer holds", () => {
    expect(
      problemsOf(withCatalog([entry({ id: "only", connection: "anthropic" })]))
    ).toContain("The agent default (claude-sonnet-4-6) is not a known model.");
  });

  it("9. refuses a default that doesn't list the role", () => {
    expect(
      problemsOf({
        ...withCatalog([
          ...DEFAULT_CATALOG,
          entry({
            id: "charts",
            connection: "anthropic",
            roles: ["chart_codegen"],
          }),
        ]),
        AI_MODEL_AGENT: "charts",
      })
    ).toContain(
      'AI_MODEL_AGENT is "charts", which doesn\'t list agent among its roles.'
    );
  });

  it("9. refuses a deprecated default, even before it retires", () => {
    expect(
      problemsOf({
        ...withCatalog([
          ...DEFAULT_CATALOG,
          entry({
            id: "old",
            connection: "anthropic",
            deprecated: { retiresOn: "2027-06-01" },
          }),
        ]),
        AI_MODEL_AGENT: "old",
      })
    ).toContain(
      'AI_MODEL_AGENT is "old", which is deprecated; a role default can\'t be.'
    );
  });

  it("10. refuses a bad AI_PROMPT_CACHING with today's message", () => {
    expect(problemsOf({ AI_PROMPT_CACHING: "nope" })).toMatch(
      /AI_PROMPT_CACHING is "nope"\. Expected "on" or "off"/
    );
  });

  it("lists all five problems of one config at once", () => {
    const message = problemsOf({
      AI_BYO_POLICY: "{",
      AI_PROMPT_CACHING: "nope",
      AI_MODEL_AGENT: "gpt-9",
      ...withCatalog([
        ...DEFAULT_CATALOG,
        entry({ id: "lost", connection: "nowhere" }),
        entry({ id: "alias", connection: "anthropic", model: "x-latest" }),
      ]),
    });
    const lines = message.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(5);
    expect(message).toMatch(/^AI model config is invalid:\n- /);
  });
});

describe("checkCapabilityFloor (case 4)", () => {
  const cap = (over: Partial<AiCapabilities>) => ({
    capabilities: { ...FULL, ...over },
  });

  it("agent: needs tools, streaming and 65,536 tokens", () => {
    expect(AGENT_MIN_CONTEXT_TOKENS).toBe(65_536);
    expect(
      checkCapabilityFloor(cap({ contextTokens: 65_536 }), "agent")
    ).toEqual([]);
    expect(
      checkCapabilityFloor(cap({ contextTokens: 65_535 }), "agent")
    ).toEqual(["a context of at least 65,536 tokens (declares 65,535)"]);
    expect(
      checkCapabilityFloor(cap({ tools: false, streaming: false }), "agent")
    ).toEqual(["tool calling", "streaming"]);
  });

  it("chart_codegen: needs 16,384 tokens and nothing else", () => {
    expect(CHART_CODEGEN_MIN_CONTEXT_TOKENS).toBe(16_384);
    expect(
      checkCapabilityFloor(
        cap({ contextTokens: 16_384, tools: false, structuredOutput: "none" }),
        "chart_codegen"
      )
    ).toEqual([]);
    expect(
      checkCapabilityFloor(cap({ contextTokens: 16_383 }), "chart_codegen")
    ).toHaveLength(1);
  });

  it.each([
    "spreadsheet_interpret",
    "api_field_classifier",
    "api_transform_suggester",
    "view_filter_suggester",
  ] as const)("%s: needs structured output, native or json", (role) => {
    expect(
      checkCapabilityFloor(
        cap({ structuredOutput: "native", tools: false }),
        role
      )
    ).toEqual([]);
    expect(
      checkCapabilityFloor(cap({ structuredOutput: "json" }), role)
    ).toEqual([]);
    expect(
      checkCapabilityFloor(cap({ structuredOutput: "none" }), role)
    ).toEqual(["structured output"]);
  });
});

describe("aliasProblem (case 5)", () => {
  it.each([
    ["openai-compatible", "llama-latest"],
    ["anthropic", "claude-3-5-sonnet-latest"],
    ["vertex", "gemini:latest"],
  ] as [AiConnectionType, string][])(
    "refuses a `latest` segment (%s %s)",
    (type, model) => {
      expect(aliasProblem(type, model)).toMatch(/moving alias/);
    }
  );

  it("refuses an undated OpenAI family name", () => {
    expect(aliasProblem("openai", "gpt-4o")).toMatch(/dated snapshot/);
  });

  it("refuses a Bedrock Anthropic model with no inference profile", () => {
    expect(aliasProblem("bedrock", "anthropic.claude-sonnet-4-6-v1:0")).toMatch(
      /inference profile/
    );
  });

  it.each([
    ["anthropic", "claude-sonnet-4-6"],
    ["bedrock", "us.anthropic.claude-sonnet-4-6-v1:0"],
    ["openai", "gpt-4o-2024-08-06"],
    ["openai-compatible", "gpt-4o"],
    ["openai-compatible", "templatest-model"],
  ] as [AiConnectionType, string][])(
    "passes a pinned or unrecognised id (%s %s)",
    (type, model) => {
      expect(aliasProblem(type, model)).toBeNull();
    }
  );
});

describe("retirement (case 6)", () => {
  const deprecated = { deprecated: { retiresOn: "2026-12-08" } };

  it("retires at the start of retiresOn, UTC", () => {
    expect(isRetired(deprecated, Date.UTC(2026, 11, 7, 23, 59, 59))).toBe(
      false
    );
    expect(isRetired(deprecated, Date.UTC(2026, 11, 8, 0, 0, 0))).toBe(true);
    expect(isRetired(deprecated, Date.UTC(2026, 11, 9))).toBe(true);
    expect(isRetired({}, NOW)).toBe(false);
  });

  it("warns about a retired entry, keeps it in the catalog and drops it from entriesForRole", () => {
    const { config, warnings } = resolveAiConfig(
      withCatalog([
        ...DEFAULT_CATALOG,
        entry({ id: "gone", connection: "anthropic", ...deprecated }),
      ]),
      NOW
    );
    expect(warnings).toEqual([
      'Model "gone" retired on 2026-12-08; no role or org can use it.',
    ]);
    expect(config.catalog.map((e) => e.id)).toContain("gone");
    expect(entriesForRole("agent", NOW, config).map((e) => e.id)).not.toContain(
      "gone"
    );
    expect(
      entriesForRole("agent", Date.UTC(2026, 11, 7), config).map((e) => e.id)
    ).toContain("gone");
  });

  it("refuses a retired role default", () => {
    expect(
      problemsOf({
        ...withCatalog([
          ...DEFAULT_CATALOG,
          entry({ id: "gone", connection: "anthropic", ...deprecated }),
        ]),
        AI_MODEL_AGENT: "gone",
      })
    ).toMatch(/AI_MODEL_AGENT is "gone", which is deprecated/);
  });
});

describe("byoOnly (case 7)", () => {
  const catalog = withCatalog([
    ...DEFAULT_CATALOG,
    entry({ id: "theirs", connection: "anthropic", byoOnly: true }),
  ]);

  it("is never listed by entriesForRole", () => {
    const config = resolveAiConfig(catalog, NOW).config;
    for (const role of AI_MODEL_ROLES) {
      expect(entriesForRole(role, NOW, config).map((e) => e.id)).not.toContain(
        "theirs"
      );
    }
  });

  it("can't be a role default", () => {
    expect(
      problemsOf({ ...catalog, AI_MODEL_CHART_CODEGEN: "theirs" })
    ).toContain(
      "AI_MODEL_CHART_CODEGEN is \"theirs\", which is byoOnly, so it can't serve chart_codegen on the platform's account."
    );
  });
});

describe("a refused catalog (adversarial F4)", () => {
  it("reports the catalog alone, not the role defaults against the built-in ids", () => {
    const message = problemsOf({
      AI_MODEL_CATALOG: JSON.stringify([
        {
          id: "Claude-x",
          connection: "anthropic",
          model: "claude-sonnet-4-6",
          displayName: "X",
          roles: ["agent"],
          capabilities: {
            tools: true,
            streaming: true,
            structuredOutput: "native",
            contextTokens: 200000,
          },
        },
      ]),
      AI_MODEL_AGENT: "Claude-x",
    });
    expect(message).toContain("AI_MODEL_CATALOG is invalid at 0.id");
    expect(message).not.toContain("not a known model");
  });

  it("still reports an empty role variable", () => {
    expect(
      problemsOf({ AI_MODEL_CATALOG: "not json", AI_MODEL_AGENT: " " })
    ).toContain("AI_MODEL_AGENT is set but empty.");
  });
});

describe("named secrets (case 8)", () => {
  it.each([
    [{ id: "oa", type: "openai", apiKeyEnv: "OA_KEY" }, "OA_KEY"],
    [
      { id: "az", type: "azure", resourceName: "r", apiKeyEnv: "OA_KEY" },
      "OA_KEY",
    ],
    [
      {
        id: "gw",
        type: "openai-compatible",
        baseURL: "http://gw",
        apiKeyEnv: "OA_KEY",
      },
      "OA_KEY",
    ],
    [{ id: "an", type: "anthropic", apiKeyEnv: "OA_KEY" }, "OA_KEY"],
    [
      {
        id: "gc",
        type: "vertex",
        project: "p",
        location: "us-east5",
        credentialsJsonEnv: "OA_KEY",
      },
      "OA_KEY",
    ],
  ])(
    "refuses connection %# when its secret variable is unset or blank",
    (c, variable) => {
      for (const value of [undefined, "  "]) {
        const message = problemsOf({
          OA_KEY: value,
          AI_CONNECTIONS: JSON.stringify([c]),
        });
        expect(message).toContain(
          `names ${variable} for its credential, but ${variable} is not set.`
        );
      }
    }
  );

  it.each([
    ["a path", "/etc/keys/vertex.json"],
    [
      "JSON with no type",
      '{"private_key":"-----BEGIN PRIVATE KEY-----SECRETKEY"}',
    ],
  ])(
    "refuses a Vertex credential that is %s, without echoing it",
    (_, value) => {
      const message = problemsOf({
        GCP_KEY: value,
        AI_CONNECTIONS: JSON.stringify([
          {
            id: "gc",
            type: "vertex",
            project: "p",
            location: "us-east5",
            credentialsJsonEnv: "GCP_KEY",
          },
        ]),
      });
      expect(message).toMatch(
        /GCP_KEY for its credential, but it isn't a Google credentials JSON/
      );
      expect(message).not.toContain("SECRETKEY");
      expect(message).not.toContain("/etc/keys");
    }
  );

  it.each([
    [
      "openai-compatible",
      {
        id: "gw",
        type: "openai-compatible",
        baseURL: "http://gw",
        apiKeyEnv: "DATABASE_URL",
      },
      "DATABASE_URL",
    ],
    [
      "openai",
      { id: "oa", type: "openai", apiKeyEnv: "STRIPE_SECRET_KEY" },
      "STRIPE_SECRET_KEY",
    ],
    [
      "anthropic",
      { id: "an", type: "anthropic", apiKeyEnv: "AUTH0_CLIENT_SECRET" },
      "AUTH0_CLIENT_SECRET",
    ],
    [
      "azure",
      {
        id: "az",
        type: "azure",
        resourceName: "r",
        apiKeyEnv: "ENCRYPTION_KEY",
      },
      "ENCRYPTION_KEY",
    ],
    [
      "bedrock",
      {
        id: "aws",
        type: "bedrock",
        region: "us-east-1",
        accessKeyIdEnv: "AWS_ID",
        secretAccessKeyEnv: "REDIS_URL",
      },
      "REDIS_URL",
    ],
    [
      "vertex",
      {
        id: "gc",
        type: "vertex",
        project: "p",
        location: "us-east5",
        credentialsJsonEnv: "TAVILY_API_KEY",
      },
      "TAVILY_API_KEY",
    ],
  ])(
    "refuses a %s connection that names a platform secret, set or not (adversarial F1)",
    (_, c, variable) => {
      const message = problemsOf({
        [variable]: "postgres://user:SECRETVALUE@db/app",
        AWS_ID: "AKIA",
        AI_CONNECTIONS: JSON.stringify([c]),
      });
      expect(message).toContain(
        `names ${variable} for its credential, which holds one of the platform's own secrets.`
      );
      expect(message).not.toContain("SECRETVALUE");
    }
  );

  it("still accepts ANTHROPIC_API_KEY and the AWS variables as provider credentials", () => {
    expect(() =>
      resolveAiConfig(
        {
          ANTHROPIC_API_KEY: "sk-ant",
          AWS_ACCESS_KEY_ID: "AKIA",
          AWS_SECRET_ACCESS_KEY: "s",
          AI_CONNECTIONS: JSON.stringify([
            { id: "anthropic", type: "anthropic" },
            {
              id: "aws",
              type: "bedrock",
              region: "us-east-1",
              accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
              secretAccessKeyEnv: "AWS_SECRET_ACCESS_KEY",
            },
          ]),
        },
        NOW
      )
    ).not.toThrow();
  });

  it("names the variable, never a value", () => {
    const message = problemsOf({
      AWS_ID: "AKIASECRETVALUE",
      AI_CONNECTIONS: JSON.stringify([
        {
          id: "aws",
          type: "bedrock",
          region: "us-east-1",
          accessKeyIdEnv: "AWS_ID",
          secretAccessKeyEnv: "AWS_SECRET",
        },
      ]),
    });
    expect(message).toContain("AWS_SECRET is not set");
    expect(message).not.toContain("AKIASECRETVALUE");
  });

  it("accepts an openai-compatible connection that names no key, and the Bedrock credential chain", () => {
    expect(() =>
      resolveAiConfig(
        {
          AI_CONNECTIONS: JSON.stringify([
            { id: "gw", type: "openai-compatible", baseURL: "http://gw" },
            { id: "aws", type: "bedrock", region: "us-east-1" },
          ]),
        },
        NOW
      )
    ).not.toThrow();
  });
});

describe("tierEntriesForRole (#1177)", () => {
  const SONNET = "claude-sonnet-4-6";
  const OPUS = "claude-opus-4-8";
  const deprecated = { deprecated: { retiresOn: "2026-12-08" } };
  const config = resolveAiConfig(
    withCatalog([
      ...DEFAULT_CATALOG,
      entry({ id: "gone", connection: "anthropic", ...deprecated }),
      entry({ id: "theirs", connection: "anthropic", byoOnly: true }),
      entry({
        id: "setup-only",
        connection: "anthropic",
        roles: ["api_field_classifier"],
      }),
    ]),
    NOW
  ).config;
  const ids = (
    role: Parameters<typeof tierEntriesForRole>[0],
    allowed: object
  ) => tierEntriesForRole(role, allowed, NOW, config).map((e) => e.id);
  let warned: Array<{ id: string; role: string }>;

  beforeEach(() => {
    warned = [];
    setTierModelWarnerForTesting((id, role) => warned.push({ id, role }));
  });
  afterEach(() => setTierModelWarnerForTesting(undefined));

  it("{} allows each role's default only", () => {
    expect(ids("agent", {})).toEqual([SONNET]);
    expect(ids("chart_codegen", {})).toEqual([OPUS]);
    expect(ids("spreadsheet_interpret", {})).toEqual([HAIKU]);
  });

  it("a listed id adds its entry after the default", () => {
    expect(ids("agent", { agent: [OPUS] })).toEqual([SONNET, OPUS]);
    // Another role's list doesn't leak.
    expect(ids("chart_codegen", { agent: [SONNET] })).toEqual([OPUS]);
  });

  it("doesn't duplicate the default when the tier lists it", () => {
    expect(ids("agent", { agent: [SONNET, HAIKU] })).toEqual([SONNET, HAIKU]);
  });

  it("orders listed entries by the catalog, not the tier's list", () => {
    expect(ids("agent", { agent: [HAIKU, OPUS] })).toEqual([
      SONNET,
      OPUS,
      HAIKU,
    ]);
  });

  it("skips an id the install doesn't hold, warning once per id", () => {
    expect(ids("agent", { agent: ["gpt-oss-120b"] })).toEqual([SONNET]);
    expect(ids("agent", { agent: ["gpt-oss-120b"] })).toEqual([SONNET]);
    expect(warned).toEqual([{ id: "gpt-oss-120b", role: "agent" }]);
  });

  it("warns once per role, so every role listing a missing id is named", () => {
    ids("agent", { agent: ["gpt-oss-120b"] });
    ids("chart_codegen", { chart_codegen: ["gpt-oss-120b"] });
    ids("chart_codegen", { chart_codegen: ["gpt-oss-120b"] });
    expect(warned).toEqual([
      { id: "gpt-oss-120b", role: "agent" },
      { id: "gpt-oss-120b", role: "chart_codegen" },
    ]);
  });

  it("drops retired and byoOnly ids without a warning", () => {
    expect(ids("agent", { agent: ["gone", "theirs"] })).toEqual([SONNET]);
    expect(warned).toEqual([]);
  });

  it("drops an id listed under a role its entry doesn't serve", () => {
    expect(ids("agent", { agent: ["setup-only"] })).toEqual([SONNET]);
    expect(
      ids("api_field_classifier", { api_field_classifier: ["setup-only"] })
    ).toEqual([HAIKU, "setup-only"]);
  });
});

describe("servingForSelection (#1179)", () => {
  const SONNET = "claude-sonnet-4-6";
  const OPUS = "claude-opus-4-8";
  const config = resolveAiConfig(
    withCatalog([
      ...DEFAULT_CATALOG,
      entry({
        id: "gone",
        connection: "anthropic",
        deprecated: { retiresOn: "2026-12-08" },
      }),
      entry({ id: "theirs", connection: "anthropic", byoOnly: true }),
      entry({
        id: "setup-only",
        connection: "anthropic",
        roles: ["api_field_classifier"],
      }),
    ]),
    NOW
  ).config;
  const serve = (modelId: string | undefined, allowed: object = {}) => {
    const { entry: e, fallback } = servingForSelection(
      "agent",
      modelId === undefined ? undefined : { modelId },
      allowed,
      NOW,
      config
    );
    return { id: e.id, fallback };
  };

  beforeEach(() => setTierModelWarnerForTesting(() => undefined));
  afterEach(() => setTierModelWarnerForTesting(undefined));

  it("serves the default with no fallback when there is no selection (case 13)", () => {
    expect(serve(undefined, { agent: [OPUS] })).toEqual({
      id: SONNET,
      fallback: null,
    });
  });

  it("serves an allowed selection (case 14)", () => {
    expect(serve(OPUS, { agent: [OPUS] })).toEqual({
      id: OPUS,
      fallback: null,
    });
    // The default is allowed on every plan.
    expect(serve(SONNET)).toEqual({ id: SONNET, fallback: null });
  });

  it("falls back with not_in_install for an unknown id (case 15)", () => {
    expect(serve("gpt-oss-120b", { agent: ["gpt-oss-120b"] })).toEqual({
      id: SONNET,
      fallback: "not_in_install",
    });
  });

  it("falls back with not_in_install for a byoOnly id or one not offered for the role (case 16)", () => {
    expect(serve("theirs", { agent: ["theirs"] })).toEqual({
      id: SONNET,
      fallback: "not_in_install",
    });
    expect(serve("setup-only", { agent: ["setup-only"] })).toEqual({
      id: SONNET,
      fallback: "not_in_install",
    });
  });

  it("fails closed for the org's account without its context (#1181)", () => {
    const serving = servingForSelection(
      "agent",
      { modelId: OPUS, account: "org" },
      { agent: [OPUS] },
      NOW,
      config
    );
    expect(serving.fallback).toBe("credential_unavailable");
    expect(serving.failClosed).toBe(true);
  });

  it("falls back with retired for a retired entry, even when the plan lists it (case 17)", () => {
    expect(serve("gone", { agent: ["gone"] })).toEqual({
      id: SONNET,
      fallback: "retired",
    });
  });

  it("falls back with not_in_plan for an entry the plan doesn't list (case 18)", () => {
    expect(serve(OPUS, {})).toEqual({ id: SONNET, fallback: "not_in_plan" });
    expect(serve(OPUS, { chart_codegen: [OPUS] })).toEqual({
      id: SONNET,
      fallback: "not_in_plan",
    });
  });
});

describe("DEFAULT_CATALOG comes from core's BUILTIN_AI_MODELS (#1253)", () => {
  it("same ids, names and order; every role; not BYO-only", () => {
    expect(DEFAULT_CATALOG.map((e) => [e.id, e.displayName])).toEqual(
      BUILTIN_AI_MODELS.map((m) => [m.id, m.displayName])
    );
    for (const e of DEFAULT_CATALOG) {
      expect(e.model).toBe(e.id);
      expect(e.roles).toEqual([...AI_MODEL_ROLES]);
      expect(e.byoOnly).toBe(false);
    }
  });

  it("reasoning follows the core entry", () => {
    expect(DEFAULT_CATALOG.map((e) => e.capabilities.reasoning)).toEqual(
      BUILTIN_AI_MODELS.map((m) => m.reasoning)
    );
  });
});

describe("orgEntriesForRole / orgEntriesForProvider (#1181)", () => {
  const config = resolveAiConfig(
    {
      ...TWO_CONNECTIONS,
      AI_MODEL_CATALOG: JSON.stringify([
        ...JSON.parse(TWO_CONNECTIONS.AI_MODEL_CATALOG!),
        entry({
          id: "bedrock-byo",
          connection: "aws",
          model: "us.anthropic.claude-opus-4-8",
          byoOnly: true,
        }),
        entry({
          id: "bedrock-gone",
          connection: "aws",
          model: "us.anthropic.claude-3",
          deprecated: { retiresOn: "2026-12-01" },
        }),
        entry({
          id: "bedrock-setup",
          connection: "aws",
          model: "us.anthropic.claude-haiku",
          roles: ["api_field_classifier"],
        }),
      ]),
    },
    NOW
  ).config;

  it("lists the role's live entries on the provider, byoOnly included, in catalog order", () => {
    expect(
      orgEntriesForRole("agent", "bedrock", NOW, config).map((e) => e.id)
    ).toEqual(["claude-bedrock", "bedrock-byo"]);
    expect(
      orgEntriesForRole("agent", "anthropic", NOW, config).map((e) => e.id)
    ).toEqual([]);
    expect(
      orgEntriesForProvider("bedrock", NOW, config).map((e) => e.id)
    ).toEqual(["claude-bedrock", "bedrock-byo", "bedrock-setup"]);
  });
});

describe("servingForSelection on the org's account (#1181)", () => {
  const SONNET = "claude-sonnet-4-6";
  const OPUS = "claude-opus-4-8";
  const config = resolveAiConfig(
    withCatalog([
      ...DEFAULT_CATALOG,
      entry({
        id: "gone",
        connection: "anthropic",
        deprecated: { retiresOn: "2026-12-08" },
      }),
      entry({ id: "theirs", connection: "anthropic", byoOnly: true }),
      entry({
        id: "setup-only",
        connection: "anthropic",
        roles: ["api_field_classifier"],
      }),
    ]),
    NOW
  ).config;
  const ok: OrgAccountContext = {
    byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
    byoEntitled: true,
    credential: { id: "cred-1", provider: "anthropic", status: "active" },
  };
  const serve = (
    modelId: string,
    org: OrgAccountContext | undefined = ok,
    cfg = config
  ) => {
    const s = servingForSelection(
      "agent",
      { modelId, account: "org" },
      {},
      NOW,
      cfg,
      org
    );
    return {
      id: s.entry.id,
      fallback: s.fallback,
      failClosed: s.failClosed,
      ...(s.accountProblem ? { accountProblem: s.accountProblem } : {}),
    };
  };
  const closed = { fallback: "credential_unavailable", failClosed: true };
  const closedFor = (accountProblem: string) => ({ ...closed, accountProblem });

  it("serves the chosen entry, byoOnly included, ignoring the tier list", () => {
    expect(serve(OPUS)).toEqual({
      id: OPUS,
      fallback: null,
      failClosed: undefined,
    });
    expect(serve("theirs")).toEqual({
      id: "theirs",
      fallback: null,
      failClosed: undefined,
    });
  });

  it("fails closed when the install's policy is off or leaves the provider out", () => {
    expect(
      serve(OPUS, { ...ok, byoPolicy: { enabled: false, connectionTypes: [] } })
    ).toMatchObject(closedFor("not_allowed"));
    expect(
      serve(OPUS, {
        ...ok,
        byoPolicy: { enabled: true, connectionTypes: ["bedrock"] },
      })
    ).toMatchObject(closedFor("not_allowed"));
  });

  it("fails closed without the plan's entitlement", () => {
    expect(serve(OPUS, { ...ok, byoEntitled: false })).toMatchObject(
      closedFor("not_entitled")
    );
  });

  it("fails closed on a missing or rejected credential", () => {
    expect(serve(OPUS, { ...ok, credential: null })).toMatchObject(
      closedFor("missing")
    );
    expect(
      serve(OPUS, {
        ...ok,
        credential: { ...ok.credential!, status: "rejected" },
      })
    ).toMatchObject(closedFor("rejected"));
    expect(
      serve(OPUS, {
        ...ok,
        credential: {
          ...ok.credential!,
          status: "rejected",
          rejectedReason: "undecryptable",
        },
      })
    ).toMatchObject(closedFor("unreadable"));
  });

  it("names the first problem in order: install, plan, account, model, key", () => {
    expect(
      serve(OPUS, {
        byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
        byoEntitled: false,
        credential: { ...ok.credential!, status: "rejected" },
      })
    ).toMatchObject(closedFor("not_entitled"));
    expect(
      serve("nope", {
        ...ok,
        credential: { ...ok.credential!, status: "rejected" },
      })
    ).toMatchObject(closedFor("model_unavailable"));
  });

  it("fails closed on an unknown entry, one not for the role, or another provider's", () => {
    expect(serve("nope")).toMatchObject(closedFor("model_unavailable"));
    expect(serve("setup-only")).toMatchObject(closedFor("model_unavailable"));
    expect(
      serve(OPUS, {
        ...ok,
        byoPolicy: { enabled: true, connectionTypes: ["anthropic", "bedrock"] },
        credential: { ...ok.credential!, provider: "bedrock" },
      })
    ).toMatchObject(closedFor("model_unavailable"));
  });

  it("a retired choice serves the role default on the same account when the provider matches", () => {
    expect(serve("gone")).toEqual({
      id: SONNET,
      fallback: "retired",
      failClosed: undefined,
    });
  });

  it("a retired choice fails closed when the role default is another provider's", () => {
    const cfg = resolveAiConfig(
      {
        ...TWO_CONNECTIONS,
        AI_MODEL_CATALOG: JSON.stringify([
          ...JSON.parse(TWO_CONNECTIONS.AI_MODEL_CATALOG!),
          entry({
            id: "bedrock-gone",
            connection: "aws",
            model: "us.anthropic.claude-3",
            deprecated: { retiresOn: "2026-12-01" },
          }),
        ]),
      },
      NOW
    ).config;
    expect(
      serve(
        "bedrock-gone",
        {
          ...ok,
          byoPolicy: { enabled: true, connectionTypes: ["bedrock"] },
          credential: { ...ok.credential!, provider: "bedrock" },
        },
        cfg
      )
    ).toMatchObject(closed);
  });
});
