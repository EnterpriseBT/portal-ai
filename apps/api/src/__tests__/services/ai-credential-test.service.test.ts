/**
 * AiCredentialTestService (#1181): the save-time key test and per-role
 * capability check, against a recording stub. Each failure maps to a fixed
 * cause; the provider's text never surfaces, and the key never reaches a
 * log or an error.
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";

import {
  resolveAiConfig,
  setAiConfigForTesting,
  type AiConfig,
} from "../../config/ai-catalog.config.js";
import {
  AiCredentialTestError,
  AiCredentialTestService,
} from "../../services/ai-credential-test.service.js";
import { OrgClientCache } from "../../services/ai-providers/org-client-cache.js";
import { ProviderRegistry } from "../../services/ai-providers/provider-registry.js";
import {
  anthropicText,
  stubEndpoint,
  type StubEndpoint,
} from "./ai-providers/stub-endpoint.js";

const KEY = "sk-ant-org-0123456789-SECRET";
const CAPS = {
  tools: true,
  streaming: true,
  structuredOutput: "native" as const,
  contextTokens: 200_000,
  reasoning: false,
};
const ROLES = [
  "agent",
  "chart_codegen",
  "spreadsheet_interpret",
  "api_field_classifier",
  "api_transform_suggester",
  "view_filter_suggester",
];

const config: AiConfig = resolveAiConfig({
  AI_CONNECTIONS: JSON.stringify([
    {
      id: "anthropic",
      type: "anthropic",
      baseURL: "https://anthropic-stub.test/v1",
    },
  ]),
  AI_MODEL_CATALOG: JSON.stringify([
    {
      id: "haiku",
      connection: "anthropic",
      model: "claude-haiku-4-5",
      displayName: "Haiku",
      roles: ROLES,
      capabilities: CAPS,
    },
  ]),
  ...Object.fromEntries(
    ROLES.map((r) => [`AI_MODEL_${r.toUpperCase()}`, "haiku"])
  ),
  ANTHROPIC_API_KEY: "platform-key",
}).config;

const anthropic = { provider: "anthropic" as const };
const settings = {
  region: null,
  resourceName: null,
  location: null,
  project: null,
};
const secrets = { apiKey: KEY };

let stub: StubEndpoint;
const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const causeOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(AiCredentialTestError);
    const e = err as AiCredentialTestError;
    // Nothing the caller might log or return carries the key.
    expect(
      JSON.stringify({
        m: e.message,
        s: e.stack,
        c: String(e.cause),
        cs: (e.cause as Error | undefined)?.stack,
      })
    ).not.toContain(KEY);
    return e.rejection;
  }
  throw new Error("expected the test to fail");
};

const testKey = () =>
  AiCredentialTestService.testKey(
    "org-1",
    anthropic.provider,
    settings,
    secrets
  );

beforeEach(() => {
  setAiConfigForTesting(config);
  OrgClientCache.clearForTesting();
});
afterEach(() => {
  setAiConfigForTesting(undefined);
  ProviderRegistry.setFetchForTesting(undefined);
  jest.useRealTimers();
});

describe("AiCredentialTestService.testKey (#1181)", () => {
  it("sends one tiny call with the org's key and caches nothing", async () => {
    stub = stubEndpoint(() => anthropicText("o"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await testKey();
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].headers["x-api-key"]).toBe(KEY);
    expect(stub.requests[0].body.model).toBe("claude-haiku-4-5");
    expect(stub.requests[0].body.max_tokens).toBeLessThanOrEqual(16);
    expect(OrgClientCache.size()).toBe(0);
  });

  it("maps 401/403 to invalid_key and 404 to no_model_access, never echoing the provider", async () => {
    for (const [status, cause] of [
      [401, "invalid_key"],
      [403, "invalid_key"],
      [404, "no_model_access"],
    ] as const) {
      stub = stubEndpoint(() =>
        respond(status, { type: "error", error: { message: `bad key ${KEY}` } })
      );
      ProviderRegistry.setFetchForTesting(stub.fetch);
      expect(await causeOf(testKey)).toBe(cause);
    }
  });

  describe("more than one model on the provider (code review #4)", () => {
    const twoModels: AiConfig = {
      ...config,
      catalog: [
        ...config.catalog,
        {
          ...config.catalog[0],
          id: "sonnet",
          model: "claude-sonnet-4-6",
          displayName: "Sonnet",
        },
      ],
    };
    const noAccess = () =>
      respond(403, {
        message:
          "You don't have access to the model with the specified model ID.",
      });

    it("passes a key whose account can use only a later model", async () => {
      setAiConfigForTesting(twoModels);
      stub = stubEndpoint((req) =>
        req.body.model === "claude-haiku-4-5" ? noAccess() : anthropicText("o")
      );
      ProviderRegistry.setFetchForTesting(stub.fetch);
      await testKey();
      expect(stub.requests.map((r) => r.body.model)).toEqual([
        "claude-haiku-4-5",
        "claude-sonnet-4-6",
      ]);
    });

    it("fails as no_model_access when every model is refused", async () => {
      setAiConfigForTesting(twoModels);
      stub = stubEndpoint(noAccess);
      ProviderRegistry.setFetchForTesting(stub.fetch);
      expect(await causeOf(testKey)).toBe("no_model_access");
      expect(stub.requests).toHaveLength(2);
    });

    it("stops at the first key-level failure", async () => {
      setAiConfigForTesting(twoModels);
      stub = stubEndpoint(() =>
        respond(401, { type: "error", error: { message: "bad key" } })
      );
      ProviderRegistry.setFetchForTesting(stub.fetch);
      expect(await causeOf(testKey)).toBe("invalid_key");
      expect(stub.requests).toHaveLength(1);
    });
  });

  it("maps a billing failure to out_of_credit and 429 to rate_limited", async () => {
    for (const [status, body, cause] of [
      [402, {}, "out_of_credit"],
      [
        400,
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              "Your credit balance is too low to access the Anthropic API.",
          },
        },
        "out_of_credit",
      ],
      [429, { error: { code: "insufficient_quota" } }, "out_of_credit"],
      [
        429,
        { type: "error", error: { type: "rate_limit_error" } },
        "rate_limited",
      ],
    ] as const) {
      stub = stubEndpoint(() => respond(status, body));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      expect(await causeOf(testKey)).toBe(cause);
    }
  });

  it("maps a network failure and a timeout to unreachable", async () => {
    ProviderRegistry.setFetchForTesting((async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    expect(await causeOf(testKey)).toBe("unreachable");

    ProviderRegistry.setFetchForTesting(
      ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason)
          );
        })) as typeof fetch
    );
    expect(
      await causeOf(() =>
        AiCredentialTestService.testKey(
          "org-1",
          "anthropic",
          settings,
          secrets,
          { timeoutMs: 20 }
        )
      )
    ).toBe("unreachable");
  });

  it("refuses a provider the catalog has no model for", async () => {
    expect(
      await causeOf(() =>
        AiCredentialTestService.testKey("org-1", "openai", settings, {
          apiKey: KEY,
        })
      )
    ).toBe("no_model_access");
  });
});

describe("AiCredentialTestService.testRole (#1181)", () => {
  const credential = {
    id: "cred-1",
    version: 1,
    name: "Org",
    provider: "anthropic" as const,
    ...settings,
    secrets,
  };

  it("refuses a model below the role's capability floor without calling it", async () => {
    stub = stubEndpoint(() => anthropicText("o"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    // Boot refuses such an entry; the check holds if one got through.
    const haiku = config.catalog.find((e) => e.id === "haiku")!;
    const small = {
      ...haiku,
      id: "small",
      capabilities: { ...CAPS, structuredOutput: "none" as const },
    };
    expect(
      await causeOf(() =>
        AiCredentialTestService.testRole(
          "org-1",
          "api_field_classifier",
          small,
          credential
        )
      )
    ).toBe("below_capability_floor");
    // A role the entry doesn't list, likewise.
    expect(
      await causeOf(() =>
        AiCredentialTestService.testRole(
          "org-1",
          "agent",
          { ...haiku, roles: ["chart_codegen"] },
          credential
        )
      )
    ).toBe("below_capability_floor");
    expect(stub.requests).toHaveLength(0);
  });

  it("calls the role's model on the credential and maps its refusal", async () => {
    stub = stubEndpoint(() => anthropicText("o"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const haiku = config.catalog.find((e) => e.id === "haiku")!;
    await AiCredentialTestService.testRole("org-1", "agent", haiku, credential);
    expect(stub.requests[0].headers["x-api-key"]).toBe(KEY);

    stub = stubEndpoint(() =>
      respond(404, { error: { message: "model not found" } })
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);
    expect(
      await causeOf(() =>
        AiCredentialTestService.testRole("org-1", "agent", haiku, credential)
      )
    ).toBe("no_model_access");
  });
});
