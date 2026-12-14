/**
 * The Content-Security-Policy ⇔ the security review's browser rows (#1285).
 *
 * The policy (`scripts/csp-policy.mjs`) is what the browser enforces; §1 of
 * `docs/DEPLOYMENT_SECURITY_REVIEW.md` is what a residency customer's review
 * reads; `SUBPROCESSORS` is the public list. This holds the three together:
 * every host the policy can allow is a classified browser subprocessor (or
 * the operator's own host), and every third-party input the policy reads has
 * a §1 browser row naming the config that controls it, and back.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cspInputFromEnv } from "../../scripts/csp-policy.mjs";
import {
  browserSubprocessors,
  classifyHost,
  cspEmittableHosts,
  SAMPLE_INSTALLS,
} from "./browser-egress-hosts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const review = readFileSync(
  join(repoRoot, "docs/DEPLOYMENT_SECURITY_REVIEW.md"),
  "utf8"
);

/** §1's browser table, as `Vector` → `Control` cell. */
function browserRows(): Map<string, string> {
  const start = review.indexOf("**Browser side");
  expect(start).toBeGreaterThan(-1);
  const rows = new Map<string, string>();
  for (const line of review.slice(start).split("\n").slice(1)) {
    if (rows.size > 0 && !line.startsWith("|")) break;
    if (!line.startsWith("|") || /^\|\s*(Vector|-)/.test(line)) continue;
    const [vector, control] = line
      .split("|")
      .slice(1)
      .map((c) => c.trim());
    rows.set(vector, control);
  }
  return rows;
}

/**
 * Each policy input that reaches a third party → its §1 row and the config
 * keys that row's Control cell must name. The API (our own) and the report
 * endpoint (the API) have no row.
 */
const INPUT_ROWS: Record<string, { row: string; names: string[] }> = {
  basemapOrigins: { row: "Map basemap tiles", names: ["BASEMAP_MODE"] },
  identity: { row: "Sign-in", names: ["VITE_AUTH0_", "OIDC"] },
  google: { row: "Google Picker", names: ["GOOGLE_OAUTH_CLIENT_ID"] },
  uploadOrigin: { row: "Uploads", names: ["UPLOAD_S3_"] },
};
const OWN_INPUTS = ["mode", "apiOrigin", "reportUri"];

describe("the Content-Security-Policy matches the security review (#1285)", () => {
  it("allows only classified hosts", () => {
    const unclassified = [...cspEmittableHosts()].filter(
      (host) => classifyHost(host.replace(/:\d+$/, "")) === undefined
    );
    expect(unclassified).toEqual([]);
  });

  it("maps every third-party host it allows to a browser-reached subprocessor", () => {
    const browserSide = browserSubprocessors();
    for (const host of cspEmittableHosts()) {
      const cls = classifyHost(host.replace(/:\d+$/, ""));
      if (typeof cls === "string")
        expect([host, browserSide.has(cls)]).toEqual([host, true]);
    }
  });

  it("covers every input the policy reads, as a §1 row or our own", () => {
    const inputs = Object.keys(cspInputFromEnv(SAMPLE_INSTALLS.saas));
    expect(inputs.sort()).toEqual(
      [...Object.keys(INPUT_ROWS), ...OWN_INPUTS].sort()
    );
  });

  it("has a §1 browser row, naming its config, for each third-party input", () => {
    const rows = browserRows();
    for (const { row, names } of Object.values(INPUT_ROWS)) {
      expect([row, rows.has(row)]).toEqual([row, true]);
      for (const name of names) {
        expect([row, name, rows.get(row)?.includes(name)]).toEqual([
          row,
          name,
          true,
        ]);
      }
    }
  });

  it("has no §1 browser row the policy doesn't read", () => {
    const known = new Set(Object.values(INPUT_ROWS).map((r) => r.row));
    expect([...browserRows().keys()].filter((r) => !known.has(r))).toEqual([]);
  });
});
