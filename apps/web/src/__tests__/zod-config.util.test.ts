import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

/**
 * Zod v4 probes for eval support with a caught `new Function("")` the first
 * time it compiles an object schema. Under the app's Content-Security-Policy
 * (#1285) the browser refuses it and reports a script-src violation on every
 * page load, though nothing breaks. `jitless` skips the probe.
 */
describe("zod runs jitless in the web app (#1285)", () => {
  it("the config module turns jitless on", async () => {
    await import("../utils/zod-config.util");
    expect(z.config().jitless).toBe(true);
  });

  it("main.tsx imports it before anything else, so no schema parses first", () => {
    const main = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../main.tsx"),
      "utf8"
    );
    const firstImport = main.match(/^import .*$/m)?.[0];
    expect(firstImport).toBe('import "./utils/zod-config.util";');
  });
});
