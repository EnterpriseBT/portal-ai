/**
 * AI model roles config (#1172): each role's settings and the prompt-caching
 * switch. The catalog and the boot guard over the `AI_MODEL_<ROLE>` overrides
 * are covered in ai-catalog.config.test.ts (#1176).
 */

import { describe, it, expect } from "@jest/globals";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import {
  AI_ROLE_ENV_VARS,
  AI_ROLE_SETTINGS,
  AI_PROMPT_CACHING_ENV_VAR,
  AiModelConfigError,
  parsePromptCaching,
  roleCache,
  type AiModelEnv,
} from "../../config/ai-models.config.js";
import { DEFAULT_CATALOG } from "../../config/ai-catalog.config.js";
import { environment } from "../../environment.js";

const UNSET: AiModelEnv = {
  AI_MODEL_AGENT: undefined,
  AI_MODEL_CHART_CODEGEN: undefined,
  AI_MODEL_SPREADSHEET_INTERPRET: undefined,
  AI_MODEL_API_FIELD_CLASSIFIER: undefined,
  AI_MODEL_API_TRANSFORM_SUGGESTER: undefined,
  AI_MODEL_VIEW_FILTER_SUGGESTER: undefined,
  AI_PROMPT_CACHING: undefined,
};

describe("AI model roles config (#1172)", () => {
  it("gives every role an env var and a default from the default catalog", () => {
    const ids = new Set(DEFAULT_CATALOG.map((m) => m.id));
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
});

describe("Prompt caching config (#1226)", () => {
  it("caches the agent's prefix for an hour and its conversation for 5 minutes", () => {
    expect(AI_ROLE_SETTINGS.agent.cache).toEqual({
      prefixTtl: "1h",
      conversationTtl: "5m",
    });
  });

  it("caches chart codegen's system prompt for 5 minutes", () => {
    expect(AI_ROLE_SETTINGS.chart_codegen.cache).toEqual({ prefixTtl: "5m" });
  });

  it("caches nothing for the other roles", () => {
    for (const role of AI_MODEL_ROLES) {
      if (role === "agent" || role === "chart_codegen") continue;
      expect(AI_ROLE_SETTINGS[role].cache).toBeUndefined();
    }
  });

  it("reads AI_PROMPT_CACHING as on when unset or on, off when off", () => {
    expect(AI_PROMPT_CACHING_ENV_VAR).toBe("AI_PROMPT_CACHING");
    expect(parsePromptCaching(undefined)).toBe(true);
    expect(parsePromptCaching("on")).toBe(true);
    expect(parsePromptCaching("off")).toBe(false);
    expect(parsePromptCaching(" off ")).toBe(false);
  });

  it.each(["", "  ", "OFF", "false", "0", "no"])(
    "refuses AI_PROMPT_CACHING=%p, naming the variable and its values",
    (raw) => {
      expect(() => parsePromptCaching(raw)).toThrow(AiModelConfigError);
      expect(() => parsePromptCaching(raw)).toThrow(
        /AI_PROMPT_CACHING.*"on".*"off"/
      );
    }
  );

  it("gives each role its own cache setting, or none when the install turned caching off", () => {
    for (const role of AI_MODEL_ROLES) {
      expect(roleCache(role, UNSET)).toEqual(AI_ROLE_SETTINGS[role].cache);
      expect(
        roleCache(role, { ...UNSET, AI_PROMPT_CACHING: "off" })
      ).toBeUndefined();
    }
  });

  it("reads AI_PROMPT_CACHING in environment.ts", () => {
    expect(Object.keys(environment)).toContain(AI_PROMPT_CACHING_ENV_VAR);
  });
});
