#!/usr/bin/env node
/**
 * PreToolUse hook (Bash): local test runs stay scoped. A full unit or
 * integration suite is CI's job (sharded, cached); locally, run only the
 * files a change touches, with `-- --testPathPattern "<pattern>"`.
 *
 * Refuses an `npm test` / `npm run test` / `test:unit` / `test:integration` /
 * `test:coverage` invocation (any workspace or --prefix) whose command segment
 * has no `--testPathPattern`. Anything else passes untouched. A person can
 * still run the full suite from their own terminal.
 */
import { readFileSync } from "node:fs";

const FULL_SUITE_SCRIPTS = new Set([
  "test",
  "test:unit",
  "test:integration",
  "test:coverage",
]);

let command = "";
try {
  command = JSON.parse(readFileSync(0, "utf8"))?.tool_input?.command ?? "";
} catch {
  process.exit(0); // Not ours to judge: let the call through.
}

/** The npm script a segment runs, if it runs one. */
function npmScript(segment) {
  const tokens = segment.trim().split(/\s+/);
  const npm = tokens.findIndex((t) => t === "npm" || t.endsWith("/npm"));
  if (npm === -1) return null;
  const rest = tokens.slice(npm + 1).filter((t) => !t.startsWith("-"));
  // `npm test` or `npm run <script>` (flags such as -w pkg may sit between).
  const runAt = rest.findIndex((t) => t === "run" || t === "run-script");
  if (runAt !== -1) return rest[runAt + 1] ?? null;
  return rest.includes("test") ? "test" : null;
}

/** The command with heredoc bodies and quoted strings blanked: they're
 *  text (a commit message naming a test script), not commands. */
const runnable = command
  .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, "")
  .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');

const offending = runnable
  .split(/&&|\|\||;|\||\n/)
  .find((segment) => {
    const script = npmScript(segment);
    return (
      script !== null &&
      FULL_SUITE_SCRIPTS.has(script) &&
      !segment.includes("--testPathPattern")
    );
  });

if (offending) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `Full test suites run in CI, not locally: "${offending.trim()}" has no --testPathPattern. ` +
          'Run only the touched or affected files, e.g. npm run test:unit -- --testPathPattern "<file-or-area>", ' +
          "then push and read `gh pr checks` for the rest.",
      },
    })
  );
}
process.exit(0);
