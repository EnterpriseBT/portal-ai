import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #1131: the bootstrap's imports decide what every page downloads. A module
// barrel (`./modules/MapWidget`) re-exports the module's heavy components, so
// importing it from `main.tsx` pulled MapLibre (and its preload) into the
// first load even though the widget itself was lazy. The D3 gate imported its
// widget statically, which inlined the d3 source in the main chunk.
// `lint:web-bundle` measures the result; this names the cause.

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string =>
  readFileSync(join(here, "..", path), "utf8");

const importSources = (source: string): string[] =>
  [...source.matchAll(/^\s*import\s[^;]*?from\s+"([^"]+)"/gms)].map(
    (m) => m[1]
  );

describe("bootstrap imports (#1131)", () => {
  it("main.tsx imports no module barrel, only a module's register util", () => {
    const barrels = importSources(read("main.tsx")).filter((src) =>
      /^\.\/(modules|workflows)\/[^/]+$/.test(src)
    );
    expect(barrels).toEqual([]);
  });

  // A tab older than the deploy's asset retention reloads onto the current
  // build instead of failing its next lazy route.
  it("main.tsx installs the chunk reload recovery before the first render", () => {
    const main = read("main.tsx");
    const install = main.indexOf("installChunkReloadRecovery(");
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(main.indexOf("createRoot("));
  });

  it("the D3 gate has no static import of the D3 widget", () => {
    const sources = importSources(
      read("modules/D3Widget/D3WidgetGate.component.tsx")
    );
    expect(sources).not.toContain("./D3Widget.component");
  });
});
