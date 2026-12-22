/**
 * #1161: no agent tool hands a caught error's text to the model. An
 * unexpected error's message can be a raw SQL statement (the bug that found
 * this) or any other server detail, and a tool result is stored in the
 * conversation everyone in the session reads. Tools route a caught error
 * through `toolFailure` / `bulkPreflightEnvelope` (tool-error.util.ts)
 * instead, which pass a 4xx refusal through and answer anything else
 * generically.
 *
 * The rule follows each file's `catch` variables (and aliases such as
 * `const e = err as Error`) and flags `x.message`, `x?.message`, `String(x)`
 * and `${x}`. The allowlist names **lines**, not files, each with the reason
 * its text can't carry server internals; an entry that matches no line
 * fails, so it can't outlive the code it excused.
 */
import { describe, it, expect } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../tools"
);

interface Allowed {
  /** A substring of the flagged line. */
  line: string;
  reason: string;
}

const API_4XX_ONLY =
  "Inside an `err instanceof ApiError` branch that returns only 4xx refusals; anything else is logged and answered generically.";

const ALLOWED: Record<string, Allowed[]> = {
  "curated-views/curated-view-tool.util.ts": [
    { line: "message: err.message }", reason: API_4XX_ONLY },
  ],
  "tags/tag-tool.util.ts": [
    { line: "message: err.message }", reason: API_4XX_ONLY },
  ],
  "sql-query.tool.ts": [
    {
      line: "const sentence = /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;",
      reason:
        "#1370: re-throws a 4xx ApiError whose details.reason is one of the gate's function refusals (its own text), adding the function_lookup pointer; any other error re-throws unchanged.",
    },
  ],
  "entity-record-update.tool.ts": [
    {
      line: "${err.message}; nothing was written",
      reason:
        "Re-throws a 4xx ApiError with its own message, prefixed by the failing item's index; only an ApiError reaches that line.",
    },
  ],
  "geocode.tool.ts": [
    {
      line: "message: err.message,",
      reason:
        "Only an ApiError from the geocoding service (its 422 refusals and 503 provider failures, written for the caller); any other error re-throws to handleToolError.",
    },
  ],
  "reverse-geocode.tool.ts": [
    {
      line: "message: err.message,",
      reason:
        "Only an ApiError from the geocoding service (its 422 refusals and 503 provider failures, written for the caller); any other error re-throws to handleToolError.",
    },
  ],
  "webhook.tool.ts": [
    {
      line: "couldn't reach its server: ${err.message}",
      reason:
        "outboundRefusal: only guardedFetch's own refusal, an ApiError carrying a known block reason (#931).",
    },
  ],
  "transform-entity-records.tool.ts": [
    {
      line: "? err.message",
      reason:
        "The SQL parser's error on the agent's own expression, raised as a 400 so it can fix the expression.",
    },
    {
      line: "pgError: err instanceof Error ? err.message : String(err),",
      reason:
        "The Postgres error on the agent's own SQL expression, carried in a 400's details so it can fix the expression.",
    },
  ],
  "visualize-d3.validate.ts": [
    {
      line: "error: err instanceof Error ? err.message : String(err),",
      reason:
        "The validation error for the agent's own generated chart program.",
    },
  ],
  "visualize-d3.tool.ts": [
    {
      line: "? err.message",
      reason:
        "Only an AiCallError reaches this line; its message is the AI service's fixed copy, never the provider's text (#1172).",
    },
  ],
};

function toolFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return toolFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path.relative(TOOLS_DIR, full).split(path.sep).join("/")]
      : [];
  });
}

/** Every line that turns a caught error into text. */
function errorTextLines(source: string): string[] {
  const names = new Set(
    [...source.matchAll(/catch\s*\(\s*(\w+)/g)].map((m) => m[1])
  );
  for (const m of source.matchAll(/const\s+(\w+)\s*=\s*(\w+)\s+as\s+\w+/g)) {
    if (names.has(m[2])) names.add(m[1]);
  }
  if (names.size === 0) return [];
  const alt = [...names].join("|");
  const reads = new RegExp(
    `\\b(${alt})\\??\\.message\\b|String\\(\\s*(${alt})\\s*\\)|\\$\\{\\s*(${alt})\\s*\\}`
  );
  return source.split("\n").filter((line) => reads.test(line));
}

describe("agent tools never return a caught error's text (#1161)", () => {
  it("catches the forms a leak takes", () => {
    const leaks = [
      "catch (e) { return { error: e?.message }; }",
      "catch (err) { return { error: String(err) }; }",
      "catch (error) { return { error: `failed: ${error}` }; }",
      "catch (err) {\nconst e = err as Error;\nreturn { error: e?.message };\n}",
      "catch (boom) { return { error: boom.message }; }",
    ];
    for (const src of leaks) {
      expect([src, errorTextLines(src).length]).toEqual([src, 1]);
    }
    expect(errorTextLines("const x = result.message;")).toEqual([]);
  });

  it("turns a caught error into text only on an allowed line", () => {
    const offenders = toolFiles(TOOLS_DIR).flatMap((file) =>
      errorTextLines(fs.readFileSync(path.join(TOOLS_DIR, file), "utf8"))
        .filter(
          (line) => !(ALLOWED[file] ?? []).some((a) => line.includes(a.line))
        )
        .map((line) => `${file}: ${line.trim()}`)
    );
    expect(offenders).toEqual([]);
  });

  it("allows only lines that still exist", () => {
    const stale = Object.entries(ALLOWED).flatMap(([file, entries]) => {
      const full = path.join(TOOLS_DIR, file);
      const lines = fs.existsSync(full)
        ? errorTextLines(fs.readFileSync(full, "utf8"))
        : [];
      return entries
        .filter((a) => !lines.some((line) => line.includes(a.line)))
        .map((a) => `${file}: ${a.line}`);
    });
    expect(stale).toEqual([]);
  });
});
