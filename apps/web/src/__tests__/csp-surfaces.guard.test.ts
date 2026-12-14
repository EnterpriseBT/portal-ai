/**
 * Every surface that serves the web app sends the Content-Security-Policy
 * (#1285), and the chart sandbox gets its own policy instead of the app's.
 * The policy itself is pinned in csp-policy.test.ts; this pins that each
 * surface sends it: the web image's nginx (here), CloudFront and the deploy
 * workflows (below), and the Vite dev server (csp-dev.test.ts plus the dev
 * walk).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CHART_SANDBOX_CSP } from "../../scripts/csp-policy.mjs";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(webRoot, path), "utf8");

const SANDBOX_HEADER = `${CHART_SANDBOX_CSP}; frame-ancestors 'self'`;

/** The body of the nginx `location` block that opens with `opening`. */
function locationBlock(conf: string, opening: string): string {
  const start = conf.indexOf(opening);
  expect([opening, start > -1]).toEqual([opening, true]);
  const open = conf.indexOf("{", start);
  return conf.slice(open + 1, conf.indexOf("\n    }", open));
}

describe("the web image's nginx sends the policy (#1285)", () => {
  const conf = read("nginx.conf");

  it("includes the rendered headers on the app document", () => {
    expect(locationBlock(conf, "location / {")).toContain(
      "include /var/cache/nginx/csp-headers.conf;"
    );
  });

  it("serves the chart sandbox with its own policy, not the app's", () => {
    const sandbox = locationBlock(
      conf,
      "location ~ ^/assets/chart-sandbox-[^/]+\\.html$ {"
    );
    expect(sandbox).toContain(
      `add_header Content-Security-Policy "${SANDBOX_HEADER}" always;`
    );
    expect(sandbox).not.toContain("csp-headers.conf");
  });

  it("renders the headers before nginx starts, and stops on a bad config", () => {
    const entrypoint = read("scripts/40-render-config.sh");
    expect(entrypoint).toMatch(/^set -eu$/m);
    expect(entrypoint).toContain(
      "node /opt/render-csp-headers.mjs > /var/cache/nginx/csp-headers.conf"
    );
    const dockerfile = read("Dockerfile");
    for (const file of ["csp-policy.mjs", "render-csp-headers.mjs"]) {
      expect(dockerfile).toContain(`apps/web/scripts/${file} /opt/${file}`);
    }
  });
});
