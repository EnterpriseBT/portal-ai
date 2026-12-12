import { describe, it, expect } from "@jest/globals";

import {
  AiCredentialCreateBodySchema,
  AiCredentialReplaceBodySchema,
  AiCredentialSchema,
} from "../../contracts/ai-credentials.contract.js";

const VALID = {
  anthropic: { provider: "anthropic", name: "Prod", apiKey: "sk-ant-123" },
  openai: { provider: "openai", name: "Prod", apiKey: "sk-123" },
  "openai-compatible": {
    provider: "openai-compatible",
    name: "Gateway",
    apiKey: "gw-123",
  },
  azure: {
    provider: "azure",
    name: "Prod",
    apiKey: "az-123",
    resourceName: "acme-openai",
  },
  bedrock: {
    provider: "bedrock",
    name: "Prod",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG",
    region: "us-east-1",
  },
  vertex: {
    provider: "vertex",
    name: "Prod",
    serviceAccountJson: '{"client_email":"a@b.iam.gserviceaccount.com"}',
    location: "us-central1",
  },
} as const;

describe("AiCredentialCreateBodySchema (#1181)", () => {
  it("accepts a valid body for every provider", () => {
    for (const body of Object.values(VALID)) {
      expect(AiCredentialCreateBodySchema.safeParse(body).success).toBe(true);
    }
  });

  it("refuses an unknown key on every provider variant", () => {
    for (const body of Object.values(VALID)) {
      expect(
        AiCredentialCreateBodySchema.safeParse({ ...body, extra: 1 }).success
      ).toBe(false);
    }
  });

  it("refuses an unknown provider", () => {
    expect(
      AiCredentialCreateBodySchema.safeParse({
        provider: "mistral",
        name: "x",
        apiKey: "k",
      }).success
    ).toBe(false);
  });

  it("trims the key and refuses an empty or oversized one", () => {
    const parsed = AiCredentialCreateBodySchema.parse({
      ...VALID.anthropic,
      apiKey: "  sk-ant-123  ",
    });
    expect(parsed).toMatchObject({ apiKey: "sk-ant-123" });
    for (const apiKey of ["   ", "k".repeat(4097)]) {
      expect(
        AiCredentialCreateBodySchema.safeParse({ ...VALID.anthropic, apiKey })
          .success
      ).toBe(false);
    }
  });

  it("requires a name", () => {
    expect(
      AiCredentialCreateBodySchema.safeParse({ ...VALID.openai, name: " " })
        .success
    ).toBe(false);
  });

  it("checks the Azure resource name pattern", () => {
    for (const resourceName of ["Acme", "-acme", "acme.openai.azure.com"]) {
      expect(
        AiCredentialCreateBodySchema.safeParse({ ...VALID.azure, resourceName })
          .success
      ).toBe(false);
    }
  });

  it("checks the Bedrock region and access key id patterns", () => {
    for (const patch of [
      { region: "US-EAST-1" },
      { region: "https://evil.example" },
      { accessKeyId: "akia-lower" },
    ]) {
      expect(
        AiCredentialCreateBodySchema.safeParse({ ...VALID.bedrock, ...patch })
          .success
      ).toBe(false);
    }
  });

  it("caps the Vertex service account JSON and checks the location", () => {
    expect(
      AiCredentialCreateBodySchema.safeParse({
        ...VALID.vertex,
        serviceAccountJson: "x".repeat(16_385),
      }).success
    ).toBe(false);
    expect(
      AiCredentialCreateBodySchema.safeParse({
        ...VALID.vertex,
        location: "us central",
      }).success
    ).toBe(false);
  });
});

describe("AiCredentialReplaceBodySchema (#1181)", () => {
  it("accepts the secret fields without a name", () => {
    for (const { name: _name, ...body } of Object.values(VALID)) {
      expect(AiCredentialReplaceBodySchema.safeParse(body).success).toBe(true);
    }
  });

  it("refuses a name: Replace keeps the credential's name", () => {
    expect(
      AiCredentialReplaceBodySchema.safeParse(VALID.anthropic).success
    ).toBe(false);
  });
});

describe("AiCredentialSchema (#1181)", () => {
  it("parses a masked credential and has no secret field", () => {
    const credential = {
      id: "c1",
      name: "Prod",
      provider: "anthropic",
      region: null,
      resourceName: null,
      location: null,
      project: null,
      keyHint: "…f2a9",
      status: "rejected",
      rejectedReason: "invalid_key",
      rejectedAt: 1,
      usedBy: ["agent"],
      created: 1,
      updated: null,
    };
    expect(AiCredentialSchema.parse(credential)).toEqual(credential);
    expect(Object.keys(AiCredentialSchema.shape)).not.toContain("secrets");
  });
});
