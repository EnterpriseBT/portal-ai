/**
 * #1182, #1223: the Helm README's self-hosted AI examples (in-cluster only,
 * and Ollama) are a security claim (no model call leaves the operator's
 * environment), so each has to boot. This test reads the fenced block each
 * README marker precedes, renders it to env the way `_env.tpl` does
 * (`AI_CONNECTIONS`, `AI_MODEL_CATALOG`, `AI_MODEL_<ROLE>`), and runs the
 * API's boot validation on it.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, it, expect } from "@jest/globals";
import { parse } from "yaml";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import {
  entryConnection,
  resolveAiConfig,
  type AiConfigEnv,
} from "../config/ai-catalog.config.js";

const here = dirname(fileURLToPath(import.meta.url));
const README = resolve(here, "../../../../deploy/helm/portalai/README.md");
const EXAMPLES = [
  { name: "in-cluster only", marker: "<!-- in-cluster-only example:" },
  { name: "Ollama", marker: "<!-- Ollama example:" },
];

interface AiValues {
  connections: unknown[];
  catalog: unknown[];
  roleDefaults: Record<string, string>;
  byoPolicy?: { enabled?: boolean; connectionTypes?: string[] };
  promptCaching?: string;
}

function readmeExample(marker: string): AiValues {
  const text = readFileSync(README, "utf8");
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`README has no "${marker}" marker`);
  const block = /```yaml\n([\s\S]*?)```/.exec(text.slice(at));
  if (!block) throw new Error(`no yaml block after "${marker}"`);
  return (parse(block[1]) as { ai: AiValues }).ai;
}

function renderEnv(ai: AiValues): AiConfigEnv {
  const env: Record<string, string> = {
    AI_CONNECTIONS: JSON.stringify(ai.connections),
    AI_MODEL_CATALOG: JSON.stringify(ai.catalog),
  };
  // As _env.tpl renders them: AI_BYO_POLICY only when enabled, and
  // AI_PROMPT_CACHING only when set.
  if (ai.byoPolicy?.enabled) {
    env.AI_BYO_POLICY = JSON.stringify({
      enabled: true,
      connectionTypes: ai.byoPolicy.connectionTypes ?? [],
    });
  }
  if (ai.promptCaching) env.AI_PROMPT_CACHING = ai.promptCaching;
  for (const [role, id] of Object.entries(ai.roleDefaults)) {
    env[`AI_MODEL_${role.toUpperCase()}`] = id;
  }
  return env;
}

describe.each(EXAMPLES)("Helm README $name AI example", ({ marker }) => {
  it("boots: the API's validation accepts it with no problems", () => {
    expect(() =>
      resolveAiConfig(renderEnv(readmeExample(marker)))
    ).not.toThrow();
  });

  it("serves every role, and every model it offers, from a Service in the cluster", () => {
    const { config } = resolveAiConfig(renderEnv(readmeExample(marker)));

    expect(Object.keys(config.roleDefaults).sort()).toEqual(
      [...AI_MODEL_ROLES].sort()
    );
    for (const entry of config.catalog) {
      const connection = entryConnection(entry, config);
      expect(connection.type).toBe("openai-compatible");
      const { hostname } = new URL((connection as { baseURL: string }).baseURL);
      expect(hostname).toMatch(/\.svc\.cluster\.local$/);
    }
    for (const role of AI_MODEL_ROLES) {
      expect(
        config.catalog.some((e) => e.id === config.roleDefaults[role])
      ).toBe(true);
    }
  });

  it("leaves organizations' own provider accounts off", () => {
    const { config } = resolveAiConfig(renderEnv(readmeExample(marker)));
    expect(config.byoPolicy.enabled).toBe(false);
  });
});
