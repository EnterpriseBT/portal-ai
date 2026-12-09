import {
  AI_MODEL_ROLES,
  AI_MODEL_ROLE_INFO,
  BUILTIN_AI_MODELS,
  BUILTIN_AI_MODEL_IDS,
} from "../../registries/ai-model-roles.js";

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
