/**
 * #1172: the AI service is the only place a model is chosen and called.
 *
 * Every call site names a model role and goes through `AiService` (its
 * `stream` / `generateText` / `generateObject` wrappers), which picks the
 * model, applies the role's timeout and retries, logs usage and cleans
 * provider errors. A call site that imported a provider package, set
 * `providerOptions`, or called the SDK's model functions directly would skip
 * all of that, and the per-org work in #1176-#1181 would miss it.
 *
 * Scans the API source (tests excluded). Only the files in ALLOWED may do
 * those things, and only `services/ai-providers/` (#1176) may import a
 * provider package: the AI service reaches providers through its registry.
 */
import { describe, it, expect } from "@jest/globals";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const apiSrc = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED = new Set([
  "services/ai.service.ts",
  "config/ai-models.config.ts",
  // #1181: the save-time probe of an org's key, which may not be saved yet.
  // It has no role, no usage billing and no retries, and runs on a one-off
  // org client; AiService's role calls never reach an unsaved key.
  "services/ai-credential-test.service.ts",
]);

/** Owns every provider package import (#1176). */
const PROVIDERS_DIR = "services/ai-providers/";

/** The breaches a file may commit, by where it lives. */
function breachesFor(path: string, source: string): string[] {
  if (path.startsWith(PROVIDERS_DIR)) return [];
  const found = violations(path, source);
  return ALLOWED.has(path)
    ? found.filter((v) => v.includes("imports the provider package"))
    : found;
}

/** The SDK functions that make a model call. */
const MODEL_CALLS = new Set([
  "streamText",
  "generateText",
  "generateObject",
  "streamObject",
  "embed",
  "embedMany",
  "generateImage",
  "experimental_generateImage",
  "generateSpeech",
  "experimental_generateSpeech",
  "transcribe",
  "experimental_transcribe",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(path);
    }
    return /\.ts$/.test(name) && !/\.d\.ts$/.test(name) ? [path] : [];
  });
}

const lineOf = (source: string, index: number) =>
  source.slice(0, index).split("\n").length;

/** Every boundary breach in one file, as `path:line: what`. */
export function violations(path: string, source: string): string[] {
  const found: string[] = [];
  const at = (index: number, what: string) =>
    found.push(`${path}:${lineOf(source, index)}: ${what}`);

  for (const m of source.matchAll(/from\s+["'](@ai-sdk\/[^"']+)["']/g)) {
    at(m.index!, `imports the provider package ${m[1]}`);
  }
  for (const m of source.matchAll(/providers\s*\.\s*anthropic/g)) {
    at(m.index!, "uses AiService.providers.anthropic");
  }
  for (const m of source.matchAll(/\bproviderOptions\b/g)) {
    at(m.index!, "sets providerOptions");
  }
  for (const m of source.matchAll(
    /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']ai["']/g
  )) {
    for (const spec of m[1].split(",")) {
      const name = spec
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)[0];
      if (MODEL_CALLS.has(name)) {
        at(m.index!, `imports ${name} from "ai"`);
      }
    }
  }
  for (const m of source.matchAll(
    /import\s+\*\s+as\s+\w+\s+from\s*["']ai["']/g
  )) {
    at(m.index!, 'imports the whole "ai" module');
  }
  return found;
}

describe("AI provider boundary (#1172, #1176)", () => {
  it("keeps provider packages, provider options and model calls inside the AI service", () => {
    const breaches = sourceFiles(apiSrc).flatMap((file) => {
      const path = relative(apiSrc, file);
      return breachesFor(path, readFileSync(file, "utf8"));
    });
    expect(breaches).toEqual([]);
  });

  it("lets only ai-providers import a provider package, even in the AI service", () => {
    const source = 'import { createAnthropic } from "@ai-sdk/anthropic";\n';
    expect(breachesFor("services/ai.service.ts", source)).toEqual([
      "services/ai.service.ts:1: imports the provider package @ai-sdk/anthropic",
    ]);
    expect(
      breachesFor("services/ai-providers/anthropic.provider.ts", source)
    ).toEqual([]);
    expect(
      breachesFor("services/ai.service.ts", "f({ providerOptions: {} });\n")
    ).toEqual([]);
  });

  it("flags a provider package import, with its file and line", () => {
    expect(
      violations(
        "x.ts",
        'const a = 1;\nimport { createOpenAI } from "@ai-sdk/openai";\n'
      )
    ).toEqual(["x.ts:2: imports the provider package @ai-sdk/openai"]);
  });

  it("flags providers.anthropic and providerOptions", () => {
    const found = violations(
      "x.ts",
      "const m = AiService.providers.anthropic('m');\nf({ providerOptions: {} });\n"
    );
    expect(found).toEqual([
      "x.ts:1: uses AiService.providers.anthropic",
      "x.ts:2: sets providerOptions",
    ]);
  });

  it("flags every SDK model call and a namespace import of ai", () => {
    const found = violations(
      "x.ts",
      'import { streamObject, embed, embedMany } from "ai";\nimport { experimental_generateImage } from "ai";\nimport * as ai from "ai";\n'
    );
    expect(found).toEqual([
      'x.ts:1: imports streamObject from "ai"',
      'x.ts:1: imports embed from "ai"',
      'x.ts:1: imports embedMany from "ai"',
      'x.ts:2: imports experimental_generateImage from "ai"',
      'x.ts:3: imports the whole "ai" module',
    ]);
  });

  it("flags a model call imported from ai, but not the SDK's other helpers", () => {
    const found = violations(
      "x.ts",
      'import {\n  tool,\n  stepCountIs,\n  generateObject as gen,\n  type ModelMessage,\n} from "ai";\n'
    );
    expect(found).toEqual(['x.ts:1: imports generateObject from "ai"']);
    expect(
      violations("y.ts", 'import { tool, stepCountIs } from "ai";\n')
    ).toEqual([]);
  });
});
