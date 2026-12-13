import {
  AI_MODEL_ROLES,
  AI_MODEL_ROLE_INFO,
  BUILTIN_AI_MODELS,
  BUILTIN_AI_MODEL_IDS,
  AI_CONNECTION_TYPES,
  AI_PROVIDER_NAMES,
  AiAccountSchema,
  AiConnectionTypeSchema,
  AiModelRoleSchema,
  toModelAttribution,
} from "../../registries/ai-model-roles.js";
import { AUDIT_ACTIONS } from "../../models/audit-log.model.js";

describe("AI model roles (#1172)", () => {
  it("lists exactly the six roles, unique and snake_case", () => {
    expect([...AI_MODEL_ROLES]).toEqual([
      "agent",
      "chart_codegen",
      "spreadsheet_interpret",
      "api_field_classifier",
      "api_transform_suggester",
      "view_filter_suggester",
    ]);
    expect(new Set(AI_MODEL_ROLES).size).toBe(AI_MODEL_ROLES.length);
    for (const role of AI_MODEL_ROLES) {
      expect(role).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
  });

  it("gives every role a name and a one-sentence description", () => {
    expect(Object.keys(AI_MODEL_ROLE_INFO).sort()).toEqual(
      [...AI_MODEL_ROLES].sort()
    );
    for (const role of AI_MODEL_ROLES) {
      const { name, description } = AI_MODEL_ROLE_INFO[role];
      expect(name.trim()).not.toBe("");
      expect(description.trim()).not.toBe("");
      expect(description.endsWith(".")).toBe(true);
    }
  });

  it("names no model or vendor in the user-facing copy", () => {
    const vendor = /claude|sonnet|opus|haiku|anthropic/i;
    for (const role of AI_MODEL_ROLES) {
      const { name, description } = AI_MODEL_ROLE_INFO[role];
      expect(name).not.toMatch(vendor);
      expect(description).not.toMatch(vendor);
    }
  });
});

describe("built-in AI models (#1253)", () => {
  it("lists the three shipped Claude models, unique ids", () => {
    expect(BUILTIN_AI_MODELS.map((m) => m.id)).toEqual([
      "claude-sonnet-4-6",
      "claude-opus-4-8",
      "claude-haiku-4-5-20251001",
    ]);
    expect(new Set(BUILTIN_AI_MODEL_IDS).size).toBe(BUILTIN_AI_MODELS.length);
  });

  it("BUILTIN_AI_MODEL_IDS mirrors the list", () => {
    expect([...BUILTIN_AI_MODEL_IDS]).toEqual(
      BUILTIN_AI_MODELS.map((m) => m.id)
    );
  });

  it("only Haiku runs without reasoning", () => {
    expect(
      BUILTIN_AI_MODELS.filter((m) => !m.reasoning).map((m) => m.id)
    ).toEqual(["claude-haiku-4-5-20251001"]);
  });
});

describe("model attribution and selection vocabulary (#1179)", () => {
  it("toModelAttribution keeps exactly modelId, displayName and account (case 11)", () => {
    expect(
      toModelAttribution({
        role: "agent",
        modelId: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        provider: "anthropic",
        account: "platform",
      })
    ).toEqual({
      modelId: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
      account: "platform",
    });
  });

  it("accounts are the platform's and the org's own (#1181), and roles parse from the registry", () => {
    expect(AiAccountSchema.options).toEqual(["platform", "org"]);
    expect(AiModelRoleSchema.options).toEqual([...AI_MODEL_ROLES]);
  });

  it("toModelAttribution keeps the org account's name and drops the credential id (#1181)", () => {
    expect(
      toModelAttribution({
        role: "agent",
        modelId: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        provider: "anthropic",
        account: "org",
        accountName: "Acme prod",
        credentialId: "cred-1",
      })
    ).toEqual({
      modelId: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
      account: "org",
      accountName: "Acme prod",
    });
  });

  it("ai_model.update is an audited action (case 12)", () => {
    expect(AUDIT_ACTIONS).toContain("ai_model.update");
  });
});

describe("Settings copy for each role and provider (#1180)", () => {
  it("every role says what it sends to the model", () => {
    for (const role of AI_MODEL_ROLES) {
      expect(AI_MODEL_ROLE_INFO[role].sends.trim().length).toBeGreaterThan(0);
    }
  });

  it("every connection type has a provider name and parses", () => {
    for (const type of AI_CONNECTION_TYPES) {
      expect(AI_PROVIDER_NAMES[type].length).toBeGreaterThan(0);
      expect(AiConnectionTypeSchema.parse(type)).toBe(type);
    }
    expect(AiConnectionTypeSchema.safeParse("gemini").success).toBe(false);
  });
});
