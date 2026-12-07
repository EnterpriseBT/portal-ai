/**
 * AI model roles config (#1172): the model list, each role's settings, and
 * the boot guard over the `AI_MODEL_<ROLE>` overrides. Every function takes
 * its env explicitly, so no case needs a module reload.
 */

import { describe, it, expect } from "@jest/globals";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import {
  AI_MODELS,
  AI_ROLE_ENV_VARS,
  AI_ROLE_SETTINGS,
  AiModelConfigError,
  assertAiModelConfig,
  parseRoleOverride,
  roleModel,
  type AiModelEnv,
} from "../../config/ai-models.config.js";
import { environment } from "../../environment.js";

const UNSET: AiModelEnv = {
  AI_MODEL_AGENT: undefined,
  AI_MODEL_CHART_CODEGEN: undefined,
  AI_MODEL_SPREADSHEET_INTERPRET: undefined,
  AI_MODEL_API_FIELD_CLASSIFIER: undefined,
  AI_MODEL_API_TRANSFORM_SUGGESTER: undefined,
  AI_MODEL_VIEW_FILTER_SUGGESTER: undefined,
};

const HAIKU = "claude-haiku-4-5-20251001";

describe("AI model roles config (#1172)", () => {
  it("resolves each role to today's model when nothing is set", () => {
    expect(roleModel("agent", UNSET).model).toBe("claude-sonnet-4-6");
    expect(roleModel("chart_codegen", UNSET).model).toBe("claude-opus-4-8");
    for (const role of [
      "spreadsheet_interpret",
      "api_field_classifier",
      "api_transform_suggester",
      "view_filter_suggester",
    ] as const) {
      expect(roleModel(role, UNSET).model).toBe(HAIKU);
    }
    for (const role of AI_MODEL_ROLES) {
      expect(roleModel(role, UNSET).provider).toBe("anthropic");
    }
  });

  it("changes only the overridden role", () => {
    const env = { ...UNSET, AI_MODEL_VIEW_FILTER_SUGGESTER: "claude-opus-4-8" };
    expect(roleModel("view_filter_suggester", env).id).toBe("claude-opus-4-8");
    for (const role of AI_MODEL_ROLES) {
      if (role === "view_filter_suggester") continue;
      expect(roleModel(role, env).id).toBe(roleModel(role, UNSET).id);
    }
  });

  it("refuses an empty value, naming the variable and the default", () => {
    expect(() => parseRoleOverride("agent", "")).toThrow(AiModelConfigError);
    expect(() => parseRoleOverride("agent", "")).toThrow(
      /AI_MODEL_AGENT is set but empty.*claude-sonnet-4-6/
    );
  });

  it("refuses a whitespace-only value like an empty one", () => {
    expect(() => parseRoleOverride("chart_codegen", "   ")).toThrow(
      /AI_MODEL_CHART_CODEGEN is set but empty.*claude-opus-4-8/
    );
  });

  it("refuses an unknown value, naming the variable, the value and every valid id", () => {
    let message = "";
    try {
      parseRoleOverride("api_field_classifier", "gpt-9");
    } catch (err) {
      expect(err).toBeInstanceOf(AiModelConfigError);
      message = (err as Error).message;
    }
    expect(message).toContain("AI_MODEL_API_FIELD_CLASSIFIER");
    expect(message).toContain('"gpt-9"');
    for (const entry of AI_MODELS) expect(message).toContain(entry.id);
  });

  it("accepts a listed id and the unset default", () => {
    expect(parseRoleOverride("agent", HAIKU)).toBe(HAIKU);
    expect(parseRoleOverride("agent", undefined)).toBe("claude-sonnet-4-6");
  });

  it("passes the boot guard on a clean env and fails it on one bad role", () => {
    expect(() => assertAiModelConfig(UNSET)).not.toThrow();
    expect(() =>
      assertAiModelConfig({ ...UNSET, AI_MODEL_SPREADSHEET_INTERPRET: "nope" })
    ).toThrow(/AI_MODEL_SPREADSHEET_INTERPRET/);
  });

  it("gives every role an env var and a default from the model list", () => {
    const ids = new Set(AI_MODELS.map((m) => m.id));
    for (const role of AI_MODEL_ROLES) {
      expect(AI_ROLE_ENV_VARS[role]).toBe(`AI_MODEL_${role.toUpperCase()}`);
      expect(ids.has(AI_ROLE_SETTINGS[role].defaultModelId)).toBe(true);
    }
  });

  it("reads every role's variable in environment.ts", () => {
    for (const role of AI_MODEL_ROLES) {
      expect(Object.keys(environment)).toContain(AI_ROLE_ENV_VARS[role]);
    }
  });

  it("keeps model ids unique", () => {
    const ids = AI_MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
