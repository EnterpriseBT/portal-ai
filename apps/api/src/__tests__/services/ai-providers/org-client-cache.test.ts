/**
 * OrgClientCache (#1181): language models on an org's own account, built
 * from the org's credential, never from the process env or the platform's
 * registry. Requests go to a recording stub.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { generateText, simulateReadableStream } from "ai";
import { MockLanguageModelV3 } from "ai/test";

import {
  resolveAiConfig,
  type AiCatalogEntry,
  type AiConfig,
} from "../../../config/ai-catalog.config.js";
import {
  OrgClientCache,
  orgBuildInputs,
  scrubbing,
  type LoadedCredential,
} from "../../../services/ai-providers/org-client-cache.js";
import { ProviderRegistry } from "../../../services/ai-providers/provider-registry.js";
import { vertexAuthOptions } from "../../../services/ai-providers/vertex.provider.js";
import {
  anthropicText,
  bedrockReply,
  responsesText,
  stubEndpoint,
  type StubEndpoint,
} from "./stub-endpoint.js";

const NOW = Date.UTC(2026, 11, 11, 12);
const CAPS = {
  tools: true,
  streaming: true,
  structuredOutput: "native" as const,
  contextTokens: 200_000,
  reasoning: false,
};

const config: AiConfig = resolveAiConfig(
  {
    ANTHROPIC_API_KEY: "platform-anthropic-key",
    AZ_KEY: "platform-azure-key",
    AI_CONNECTIONS: JSON.stringify([
      {
        id: "anthropic",
        type: "anthropic",
        baseURL: "https://anthropic-stub.test/v1",
      },
      {
        id: "az",
        type: "azure",
        baseURL: "https://operator-gateway.test/openai",
        apiKeyEnv: "AZ_KEY",
      },
      { id: "aws", type: "bedrock", region: "us-east-1" },
      {
        id: "gc",
        type: "vertex",
        project: "operator-project",
        location: "us-east5",
      },
    ]),
    AI_MODEL_CATALOG: JSON.stringify(
      [
        ["sonnet", "anthropic", "claude-sonnet-4-6"],
        ["gpt", "az", "gpt-5-deployment"],
        ["bedrock-sonnet", "aws", "us.anthropic.claude-sonnet-4-6"],
        ["vertex-sonnet", "gc", "claude-sonnet-4-6"],
      ].map(([id, connection, model]) => ({
        id,
        connection,
        model,
        displayName: id,
        roles: [
          "agent",
          "chart_codegen",
          "spreadsheet_interpret",
          "api_field_classifier",
          "api_transform_suggester",
          "view_filter_suggester",
        ],
        capabilities: CAPS,
      }))
    ),
    AI_MODEL_AGENT: "sonnet",
    AI_MODEL_CHART_CODEGEN: "sonnet",
    AI_MODEL_SPREADSHEET_INTERPRET: "sonnet",
    AI_MODEL_API_FIELD_CLASSIFIER: "sonnet",
    AI_MODEL_API_TRANSFORM_SUGGESTER: "sonnet",
    AI_MODEL_VIEW_FILTER_SUGGESTER: "sonnet",
  },
  NOW
).config;

const entry = (id: string): AiCatalogEntry =>
  config.catalog.find((e) => e.id === id)!;

const credential = (
  over: Partial<LoadedCredential> = {}
): LoadedCredential => ({
  id: "cred-a",
  version: 1,
  name: "Org A",
  provider: "anthropic",
  region: null,
  resourceName: null,
  location: null,
  project: null,
  secrets: { apiKey: "org-a-key" },
  ...over,
});

let stub: StubEndpoint;

beforeEach(() => {
  OrgClientCache.clearForTesting();
});

afterEach(() => {
  ProviderRegistry.setFetchForTesting(undefined);
  ProviderRegistry.setGoogleAuthForTesting(undefined);
  OrgClientCache.clearForTesting();
});

const call = (e: AiCatalogEntry, c: LoadedCredential) =>
  generateText({
    model: OrgClientCache.languageModel(e, c, config),
    prompt: "ok",
    maxRetries: 0,
  });

describe("OrgClientCache (#1181)", () => {
  it("sends the org's key to the operator's endpoint, never the platform's key", async () => {
    process.env.ANTHROPIC_API_KEY = "platform-anthropic-key";
    stub = stubEndpoint(() => anthropicText("hi"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await call(entry("sonnet"), credential());
    expect(stub.requests[0].host).toBe("anthropic-stub.test");
    expect(stub.requests[0].headers["x-api-key"]).toBe("org-a-key");
    expect(JSON.stringify(stub.requests)).not.toContain(
      "platform-anthropic-key"
    );
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("gives two orgs on one provider distinct clients, each with its own key", async () => {
    stub = stubEndpoint(() => anthropicText("hi"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const a = credential();
    const b = credential({
      id: "cred-b",
      name: "Org B",
      secrets: { apiKey: "org-b-key" },
    });
    expect(OrgClientCache.languageModel(entry("sonnet"), a, config)).not.toBe(
      OrgClientCache.languageModel(entry("sonnet"), b, config)
    );
    await call(entry("sonnet"), a);
    await call(entry("sonnet"), b);
    await call(entry("sonnet"), a);
    expect(stub.requests.map((r) => r.headers["x-api-key"])).toEqual([
      "org-a-key",
      "org-b-key",
      "org-a-key",
    ]);
    expect(OrgClientCache.size()).toBe(2);
  });

  it("misses the cache on a new version, and evict drops every client of the credential", async () => {
    stub = stubEndpoint(() => anthropicText("hi"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await call(entry("sonnet"), credential());
    await call(
      entry("sonnet"),
      credential({ version: 2, secrets: { apiKey: "org-a-new" } })
    );
    expect(stub.requests[1].headers["x-api-key"]).toBe("org-a-new");
    expect(OrgClientCache.size()).toBe(2);
    OrgClientCache.evict("cred-a");
    expect(OrgClientCache.size()).toBe(0);
  });

  it("evicts the least recently used client past MAX", () => {
    const first = credential({ id: "first" });
    OrgClientCache.languageModel(entry("sonnet"), first, config);
    for (let i = 0; i < OrgClientCache.MAX; i++) {
      OrgClientCache.languageModel(
        entry("sonnet"),
        credential({ id: `c${i}` }),
        config
      );
      // Keep `c0` warm, so it outlives older entries.
      OrgClientCache.languageModel(
        entry("sonnet"),
        credential({ id: "c0" }),
        config
      );
    }
    expect(OrgClientCache.size()).toBe(OrgClientCache.MAX);
    const before = OrgClientCache.size();
    OrgClientCache.evict("first");
    expect(OrgClientCache.size()).toBe(before); // already evicted
    OrgClientCache.evict("c0");
    expect(OrgClientCache.size()).toBe(before - 1); // still held
  });

  it("never builds into the platform registry", () => {
    const built = ProviderRegistry.builtCount();
    OrgClientCache.languageModel(entry("sonnet"), credential(), config);
    OrgClientCache.languageModel(
      entry("gpt"),
      credential({ provider: "azure", resourceName: "acme" }),
      config
    );
    expect(ProviderRegistry.builtCount()).toBe(built);
  });

  it("refuses a credential for another provider", () => {
    expect(() =>
      OrgClientCache.languageModel(entry("gpt"), credential(), config)
    ).toThrow(/anthropic credential can't serve a azure connection/);
  });

  it("sends Azure to the org's resource, not the operator's gateway, and Bedrock to the org's region with its keys", async () => {
    stub = stubEndpoint((r) =>
      r.host.includes("azure")
        ? responsesText("hi")
        : bedrockReply({ text: "hi" })
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await call(
      entry("gpt"),
      credential({
        id: "az",
        provider: "azure",
        resourceName: "acme-openai",
        secrets: { apiKey: "org-az-key" },
      })
    );
    expect(stub.requests[0].host).toBe("acme-openai.openai.azure.com");
    expect(stub.requests[0].headers["api-key"]).toBe("org-az-key");

    await call(
      entry("bedrock-sonnet"),
      credential({
        id: "aws",
        provider: "bedrock",
        region: "eu-west-1",
        secrets: {
          accessKeyId: "AKIAORGEXAMPLE0001",
          secretAccessKey: "org-secret",
        },
      })
    );
    expect(stub.requests[1].host).toBe(
      "bedrock-runtime.eu-west-1.amazonaws.com"
    );
    expect(stub.requests[1].headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAORGEXAMPLE0001\//
    );
  });

  it("sends Vertex to the org's project and location, authenticating with the org's key file only", async () => {
    const json = JSON.stringify({
      type: "service_account",
      project_id: "acme-ai",
      client_email: "a@acme-ai.iam.gserviceaccount.com",
      private_key: "k",
    });
    const vertex = credential({
      id: "gc",
      provider: "vertex",
      project: "acme-ai",
      location: "europe-west4",
      secrets: { serviceAccountJson: json },
    });
    const inputs = orgBuildInputs(config.connections.get("gc")!, vertex);
    // The key file, never Application Default Credentials.
    expect(
      vertexAuthOptions(inputs.connection as never, { env: inputs.env })
    ).toEqual({ credentials: JSON.parse(json) });

    ProviderRegistry.setGoogleAuthForTesting({
      getAccessToken: async () => ({ token: "t" }),
    });
    stub = stubEndpoint(() => anthropicText("hi"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await call(entry("vertex-sonnet"), vertex);
    expect(stub.requests[0].host).toBe(
      "europe-west4-aiplatform.googleapis.com"
    );
    expect(new URL(stub.requests[0].url).pathname).toContain(
      "/projects/acme-ai/locations/europe-west4/"
    );
  });

  it("scrubs the key from a streamed error that is a plain string (code review #6)", async () => {
    const secret = "sk-org-STREAMED-0123456789";
    const model = scrubbing(
      new MockLanguageModelV3({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: "error", error: `Invalid API key ${secret}` },
            ] as never[],
          }),
        }),
      }),
      { apiKey: secret }
    ) as MockLanguageModelV3;
    const { stream } = await model.doStream({ prompt: [] } as never);
    const parts: unknown[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    expect(parts).toHaveLength(1);
    expect(JSON.stringify(parts)).not.toContain(secret);
    expect((parts[0] as { error: string }).error).toContain("Invalid API key");
  });
});
