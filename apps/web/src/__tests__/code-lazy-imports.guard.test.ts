import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// #1220: highlight.js and the code formatters load with the first code that
// needs them, never in the first load. A static import anywhere else would
// pull them into whichever chunk imports it, the entry chunk included.
// `lint:web-bundle` measures the first load; this names the cause.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOADER = "utils/highlight.loader.ts";
const LOADER_IMPORTER = "utils/code-highlight.util.ts";
const SQL_LOADER = "utils/sql-format.loader.ts";
const FORMAT_IMPORTER = "utils/code-format.util.ts";

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" || name === "stories"
        ? []
        : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name)
      ? [path]
      : [];
  });

/**
 * Specifiers of static `import … from "x"`, `export … from "x"` and
 * `import "x"` statements. Type-only imports are erased, so they don't count.
 */
const staticImports = (source: string): string[] =>
  [
    ...source.matchAll(
      /^\s*(?:import|export)\s(?!type\s)[^;]*?from\s+"([^"]+)"/gms
    ),
    ...source.matchAll(/^\s*import\s+"([^"]+)"/gm),
  ].map((m) => m[1]);

const files = sourceFiles(SRC).map((path) => ({
  rel: relative(SRC, path).split("\\").join("/"),
  source: readFileSync(path, "utf8"),
}));

describe("code highlighting and formatting load lazily (#1220)", () => {
  it("only the highlight loader imports highlight.js", () => {
    const offenders = files
      .filter((f) => f.rel !== LOADER)
      .filter((f) =>
        staticImports(f.source).some((s) => /^highlight\.js(\/|$)/.test(s))
      )
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("nothing imports prettier statically, nor sql-formatter outside its loader", () => {
    const offenders = files
      .filter((f) => f.rel !== SQL_LOADER)
      .filter((f) =>
        staticImports(f.source).some((s) =>
          /^(prettier|sql-formatter)(\/|$)/.test(s)
        )
      )
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("the loader is reached only by code-highlight.util's dynamic import", () => {
    const offenders = files
      .filter((f) => f.rel !== LOADER_IMPORTER)
      .filter((f) => /highlight\.loader/.test(f.source))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
    const importer = files.find((f) => f.rel === LOADER_IMPORTER)!;
    expect(
      staticImports(importer.source).filter((s) => /highlight\.loader/.test(s))
    ).toEqual([]);
    expect(importer.source).toMatch(/import\("\.\/highlight\.loader"\)/);
  });

  it("the SQL formatter's loader is reached only by code-format.util's dynamic import", () => {
    const offenders = files
      .filter((f) => f.rel !== FORMAT_IMPORTER && f.rel !== SQL_LOADER)
      .filter((f) => /sql-format\.loader/.test(f.source))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
    const importer = files.find((f) => f.rel === FORMAT_IMPORTER)!;
    expect(
      staticImports(importer.source).filter((s) => /sql-format\.loader/.test(s))
    ).toEqual([]);
    expect(importer.source).toMatch(/import\("\.\/sql-format\.loader"\)/);
  });
});
