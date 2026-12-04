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

// A statement at column 0 that runs something at load:
// - a call: `register(…)`, `x.y(…)`, `void init()`, `(() => …)()`;
// - a member assignment, i.e. a patch: `Foo.prototype.bar = …`,
//   `globalThis.x = …`, `window["y"] = …`.
// Declarations and exports start with keywords, so neither matches. A
// `const x = f(…)` initializer isn't flagged: core's are pure factories
// (zod schemas, registries built from literals), and a module whose export a
// page uses keeps its initializers anyway.
const TOP_LEVEL_CALL =
  /^(?:void\s+|await\s+)?(?:[A-Za-z_$][\w$.]*|\(.*\))\s*\(/;
const TOP_LEVEL_PATCH =
  /^[A-Za-z_$][\w$]*(?:\.[\w$]+|\[[^\]]+\])+\s*(?:=(?!=)|\+=|\|\|=|\?\?=)/;

describe("core sideEffects (#1131)", () => {
  it('declares "sideEffects": ["*.css"]', () => {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8")
    );
    expect(pkg.sideEffects).toEqual(["*.css"]);
  });

  it("the detectors catch a call and a patch", () => {
    for (const line of [
      "registerBuiltin();",
      "void init();",
      "Array.prototype.last = function () {};",
      'globalThis["x"] = 1;',
    ]) {
      expect(TOP_LEVEL_CALL.test(line) || TOP_LEVEL_PATCH.test(line)).toBe(
        true
      );
    }
    for (const line of [
      "export const x = z.object({});",
      "const a = b === c;",
      "  foo.bar = 1;",
    ]) {
      expect(TOP_LEVEL_CALL.test(line) || TOP_LEVEL_PATCH.test(line)).toBe(
        false
      );
    }
  });

  it("no source module runs a call or patch at load", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      // Setting a property on the module's own binding (`X.displayName = …`)
      // patches nothing outside it, so dropping it with the module is safe.
      const declaredHere = (line: string): boolean => {
        const base = /^([A-Za-z_$][\w$]*)/.exec(line)?.[1];
        return (
          base !== undefined &&
          new RegExp(
            `^(?:export\\s+)?(?:const|let|var|function|class)\\s+${base}\\b`,
            "m"
          ).test(text)
        );
      };
      return text
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(
          ({ line }) =>
            TOP_LEVEL_CALL.test(line) ||
            (TOP_LEVEL_PATCH.test(line) && !declaredHere(line))
        )
        .map(
          ({ line, i }) =>
            `${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`
        );
    });
    expect(offenders).toEqual([]);
  });
});
