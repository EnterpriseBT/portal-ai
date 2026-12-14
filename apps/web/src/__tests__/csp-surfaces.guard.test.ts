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

import {
  buildCsp,
  CHART_SANDBOX_CSP,
  CHART_SANDBOX_HEADER_CSP,
  cspInputFromEnv,
} from "../../scripts/csp-policy.mjs";
import { SAMPLE_INSTALLS } from "./browser-egress-hosts";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(webRoot, path), "utf8");

const SANDBOX_HEADER = CHART_SANDBOX_HEADER_CSP;

// The sandbox document is served from the app's origin, so its isolation
// can't rest on the iframe's sandbox attribute alone: opened as a top-level
// window it would run on the app origin, beside the session (#1285 security
// review). The header's sandbox directive gives it an opaque origin however
// it is loaded, and COOP cuts the opener's handle.
describe("the chart sandbox header", () => {
  it("is its own policy, framed by the app only, sandboxed with scripts only", () => {
    expect(SANDBOX_HEADER).toBe(
      `${CHART_SANDBOX_CSP}; frame-ancestors 'self'; sandbox allow-scripts`
    );
  });
});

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
    expect(sandbox).toContain(
      'add_header Cross-Origin-Opener-Policy "same-origin" always;'
    );
    expect(sandbox).not.toContain("csp-headers.conf");
  });

  it("the Vite dev server sends the sandbox the same header and COOP", () => {
    const vite = read("vite.config.ts");
    expect(vite).toContain(
      'res.setHeader("Content-Security-Policy", CHART_SANDBOX_HEADER_CSP);'
    );
    expect(vite).toContain(
      'res.setHeader("Cross-Origin-Opener-Policy", "same-origin");'
    );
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

describe("CloudFront and the SaaS deploys send the policy (#1285)", () => {
  const template = read("../../infra/cloudformation/frontend.yml");

  /** The resource block named `name`, up to the next top-level resource. */
  const resource = (name: string) => {
    const start = template.indexOf(`\n  ${name}:\n`);
    expect([name, start > -1]).toEqual([name, true]);
    const rest = template.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it("takes the policy, its mode and the reporting endpoint as parameters", () => {
    expect(template).toMatch(/\n {2}ContentSecurityPolicy:\n {4}Type: String/);
    expect(template).toMatch(
      /\n {2}CspMode:\n[\s\S]*?AllowedValues: \[enforce, report-only\]/
    );
    expect(template).toMatch(/\n {2}ReportingEndpoints:\n {4}Type: String/);
  });

  it("sends it on the app: enforced, or report-only, plus Reporting-Endpoints", () => {
    const policy = resource("FrontendResponseHeadersPolicy");
    expect(policy).toContain(
      "ContentSecurityPolicy: !Ref ContentSecurityPolicy"
    );
    expect(policy).toContain("Header: Content-Security-Policy-Report-Only");
    expect(policy).toContain("Header: Reporting-Endpoints");
    expect(policy).toContain("Header: Cross-Origin-Opener-Policy");
  });

  it("serves the chart sandbox with its own policy, not the app's", () => {
    const sandbox = resource("ChartSandboxResponseHeadersPolicy");
    expect(sandbox).toContain(`ContentSecurityPolicy: "${SANDBOX_HEADER}"`);
    expect(sandbox).toMatch(
      /Header: Cross-Origin-Opener-Policy\s+Value: same-origin/
    );
    expect(sandbox).not.toContain("!Ref ContentSecurityPolicy");
    const distribution = resource("CloudFrontDistribution");
    expect(distribution).toMatch(
      /PathPattern: \/assets\/chart-sandbox-\*[\s\S]*?ResponseHeadersPolicyId: !Ref ChartSandboxResponseHeadersPolicy/
    );
  });

  it.each(["deploy-dev.yml", "deploy-prod.yml"])(
    "%s computes the policy with print-csp.mjs and passes it to the frontend stack",
    (workflow) => {
      const yml = read(`../../.github/workflows/${workflow}`);
      const step = yml.slice(
        yml.indexOf("- name: Deploy frontend stack"),
        yml.indexOf("- name:", yml.indexOf("- name: Deploy frontend stack") + 1)
      );
      expect(step).toContain("node apps/web/scripts/print-csp.mjs");
      for (const param of [
        "ContentSecurityPolicy=",
        "CspMode=",
        "ReportingEndpoints=",
      ]) {
        expect([workflow, param, step.includes(param)]).toEqual([
          workflow,
          param,
          true,
        ]);
      }
      expect(step).toContain(
        workflow === "deploy-prod.yml"
          ? "CSP_MODE: report-only"
          : "CSP_MODE: enforce"
      );
    }
  );

  it("fits CloudFront's 1,783-character Content-Security-Policy limit", () => {
    const { value } = buildCsp(cspInputFromEnv(SAMPLE_INSTALLS.saas));
    expect(value.length).toBeLessThanOrEqual(1783);
  });
});
