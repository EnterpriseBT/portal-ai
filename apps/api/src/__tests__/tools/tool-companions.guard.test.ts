/**
 * #1370: explicit composition. A tool that sends the agent to a system tool
 * that isn't always available (in its description, schema or messages)
 * declares that tool in its capability's `companions`, so the session that
 * has the tool always has the one it names. A missing declaration would
 * leave the agent calling a tool the session lacks; this fails CI instead.
 *
 * It reads each agent tool's source (`src/tools/**`, by its `slug`), and the
 * hand-authored mirrors in core's `BUILTIN_TOOLPACKS`. A file naming
 * `FUNCTION_LOOKUP_TOOL` names `function_lookup`.
 */
import { describe, it, expect } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALL_TOOL_CAPABILITIES,
  BUILTIN_TOOLPACKS,
  SYSTEM_TOOL_CAPABILITIES,
} from "@portalai/core/registries";
import type { ToolCapability } from "@portalai/core/models";

const TOOLS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../tools"
);

/** Constants that stand for a tool's slug in source. */
const SLUG_CONSTANTS: Record<string, string> = {
  FUNCTION_LOOKUP_TOOL: "function_lookup",
};

/** System tools that must be declared to be named. */
const companionOnly = (caps: Record<string, ToolCapability>) =>
  Object.entries(caps)
    .filter(([, cap]) => !cap.alwaysAvailable)
    .map(([slug]) => slug);

/** The companion-only system tools a text names. */
function namedSystemTools(text: string, slugs: readonly string[]): string[] {
  const named = new Set<string>();
  for (const slug of slugs) {
    if (new RegExp(`\\b${slug}\\b`).test(text)) named.add(slug);
  }
  for (const [constant, slug] of Object.entries(SLUG_CONSTANTS)) {
    if (slugs.includes(slug) && new RegExp(`\\b${constant}\\b`).test(text)) {
      named.add(slug);
    }
  }
  return [...named];
}

/** Violations: a tool naming a companion-only tool it doesn't declare. */
function undeclared(
  texts: ReadonlyArray<{ tool: string; text: string }>,
  capabilities: Record<string, ToolCapability>,
  systemCapabilities: Record<string, ToolCapability>
): string[] {
  const slugs = companionOnly(systemCapabilities);
  const out: string[] = [];
  for (const { tool, text } of texts) {
    for (const slug of namedSystemTools(text, slugs)) {
      if (slug === tool) continue;
      if (!capabilities[tool]?.companions?.includes(slug as never)) {
        out.push(`${tool} names ${slug} without declaring it a companion`);
      }
    }
  }
  return out;
}

function toolFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return toolFiles(full);
    return entry.name.endsWith(".tool.ts") ? [full] : [];
  });
}

/** Each agent tool's source, attributed to every slug its file defines. */
const sourceTexts = toolFiles(TOOLS_DIR).flatMap((file) => {
  const text = fs.readFileSync(file, "utf8");
  return [...text.matchAll(/\bslug = "([a-z0-9_]+)"/g)].map((m) => ({
    tool: m[1],
    text,
  }));
});

const mirrorTexts = BUILTIN_TOOLPACKS.flatMap((pack) =>
  pack.tools.map((t) => ({
    tool: t.name,
    text: `${t.description} ${JSON.stringify(t.parameterSchema)} ${JSON.stringify(t.examples ?? [])}`,
  }))
);

describe("tool companions (#1370)", () => {
  it("reads the agent tools' sources", () => {
    expect(sourceTexts.map((t) => t.tool)).toEqual(
      expect.arrayContaining(["sql_query", "function_lookup", "current_time"])
    );
  });

  it("every tool that names a companion-only system tool declares it", () => {
    expect(
      undeclared(
        [...sourceTexts, ...mirrorTexts],
        ALL_TOOL_CAPABILITIES,
        SYSTEM_TOOL_CAPABILITIES
      )
    ).toEqual([]);
  });

  it("catches a removed declaration (seeded)", () => {
    const withoutDeclaration = {
      ...ALL_TOOL_CAPABILITIES,
      sql_query: { ...ALL_TOOL_CAPABILITIES.sql_query, companions: undefined },
    };
    expect(
      undeclared(sourceTexts, withoutDeclaration, SYSTEM_TOOL_CAPABILITIES)
    ).toContain(
      "sql_query names function_lookup without declaring it a companion"
    );
  });

  it("catches an undeclared citation, by name or by constant (seeded)", () => {
    expect(
      undeclared(
        [
          { tool: "visualize_d3", text: "Call `function_lookup` first." },
          { tool: "cluster", text: "see ${FUNCTION_LOOKUP_TOOL}" },
        ],
        ALL_TOOL_CAPABILITIES,
        SYSTEM_TOOL_CAPABILITIES
      )
    ).toEqual([
      "visualize_d3 names function_lookup without declaring it a companion",
      "cluster names function_lookup without declaring it a companion",
    ]);
  });

  it("an always-available system tool needs no declaration", () => {
    expect(
      undeclared(
        [{ tool: "cluster", text: "resolve it with `period_lookup`" }],
        ALL_TOOL_CAPABILITIES,
        SYSTEM_TOOL_CAPABILITIES
      )
    ).toEqual([]);
  });
});
