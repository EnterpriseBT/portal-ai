/**
 * #1161: no agent tool hands a caught error's text to the model. An
 * unexpected error's message can be a raw SQL statement (the bug that found
 * this) or any other server detail, and a tool result is stored in the
 * conversation everyone in the session reads. Tools route a caught error
 * through `toolFailure` (tool-error.util.ts) instead, which passes a 4xx
 * refusal through and answers anything else generically.
 *
 * The allowlist holds only files whose `.message` use is safe by
 * construction, each with its reason. A new entry needs the same: a reason
 * the text can't carry server internals.
 */
import { describe, it, expect } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../tools"
);

const ALLOWED: Record<string, string> = {
  "tool-error.util.ts":
    "The helper itself: .message only for a 4xx ApiError or a ZodError issue.",
  "curated-views/curated-view-tool.util.ts":
    "runViewTool: .message only for a 4xx ApiError; unexpected errors are logged and answered generically.",
  "tags/tag-tool.util.ts":
    "runTagTool: .message only for a 4xx ApiError; unexpected errors are logged and answered generically.",
  "transform-entity-records.tool.ts":
    "The Postgres error on the agent's own SQL expression, carried in an ApiError's details so it can fix the expression.",
  "visualize-d3.validate.ts":
    "The validation error for the agent's own generated chart program.",
  "entity-record-update.tool.ts":
    "Re-throws a 4xx ApiError with its own message, prefixed by the failing item's index; only an ApiError reaches that line.",
  "bulk-geocode-records.tool.ts":
    "toEnvelope: .message only for a 4xx ApiError; anything else goes through toolFailure.",
  "geocode.tool.ts":
    "Only an ApiError from the geocoding service (its 422 refusals and 503 provider failures, written for the caller); any other error re-throws to handleToolError.",
  "reverse-geocode.tool.ts":
    "Only an ApiError from the geocoding service (its 422 refusals and 503 provider failures, written for the caller); any other error re-throws to handleToolError.",
  "webhook.tool.ts":
    "outboundRefusal: only guardedFetch's own refusal, an ApiError carrying a known block reason (#931).",
  "visualize-d3.tool.ts":
    "The codegen model's error, fed back so the chart can be regenerated; it carries no server internals.",
};

/** A caught error's text: `err.message`, `error.message`, `e.message`. */
const READS_MESSAGE = /\b(err|error|e)\.message\b/;

function toolFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return toolFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path.relative(TOOLS_DIR, full).split(path.sep).join("/")]
      : [];
  });
}

describe("agent tools never return a caught error's text (#1161)", () => {
  it("reads an error's .message only in an allowed file", () => {
    const offenders = toolFiles(TOOLS_DIR).filter(
      (file) =>
        !(file in ALLOWED) &&
        READS_MESSAGE.test(fs.readFileSync(path.join(TOOLS_DIR, file), "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("names only files that exist", () => {
    const files = new Set(toolFiles(TOOLS_DIR));
    expect(Object.keys(ALLOWED).filter((f) => !files.has(f))).toEqual([]);
  });
});
