/**
 * `sideEffects` declaration guard (#1131).
 *
 * core's package.json declares `"sideEffects": ["*.css"]`, telling the web
 * bundler that importing a core module runs nothing but its stylesheets. The
 * bundler then drops the barrel re-exports a page doesn't use (the DataTable's
 * @dnd-kit, the markdown pipeline) instead of shipping all of core in the
 * first load. The declaration is only true while no core module runs code at
 * load: a top-level call (a registration, a polyfill, a global patch) would be
 * dropped silently in the web build. This fails on one.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ["__tests__", "__mocks__", "stories"].includes(entry.name)
        ? []
        : sourceFiles(full);
    }
    return /\.tsx?$/.test(entry.name) &&
      !/\.(stories|d)\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });

// A statement at column 0 that calls something: `register(…)`, `x.y(…)`,
// `void init()`, `(() => …)()`. Declarations and exports start with keywords.
const TOP_LEVEL_CALL =
  /^(?:void\s+|await\s+)?(?:[A-Za-z_$][\w$.]*|\(.*\))\s*\(/;

describe("core sideEffects (#1131)", () => {
  it('declares "sideEffects": ["*.css"]', () => {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8")
    );
    expect(pkg.sideEffects).toEqual(["*.css"]);
  });

  it("no source module runs a call at load", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => TOP_LEVEL_CALL.test(line))
        .map(
          ({ line, i }) =>
            `${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`
        )
    );
    expect(offenders).toEqual([]);
  });
});
