// Renders the web image's security response headers (#1285) as an nginx
// include, from the container's env, before nginx starts
// (40-render-config.sh writes it to /var/cache/nginx/csp-headers.conf, which
// nginx.conf includes in `location /`). The policy is csp-policy.mjs's, so
// each install's names its own identity provider, upload store and basemap.
//
// It throws on a config it can't turn into a policy (CspConfigError), and
// the entrypoint's `set -e` then stops the container: an install never serves
// a permissive policy, or none.

import { buildCsp, cspInputFromEnv, CspConfigError } from "./csp-policy.mjs";

/** An nginx double-quoted string. */
const quote = (value) => `"${String(value).replace(/["\\]/g, "\\$&")}"`;

const header = (name, value) => `add_header ${name} ${quote(value)} always;`;

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string} nginx `add_header` lines
 */
export function renderCspHeadersConf(env = {}) {
  const csp = buildCsp(cspInputFromEnv(env));
  const lines = [
    "# Rendered at container start by render-csp-headers.mjs (#1285).",
    header(csp.name, csp.value),
  ];
  if (csp.reportingEndpoints) {
    lines.push(header("Reporting-Endpoints", csp.reportingEndpoints));
  }
  // The OAuth connectors' popups need the opener (same as CloudFront's
  // FrontendResponseHeadersPolicy and the Vite dev server).
  lines.push(header("Cross-Origin-Opener-Policy", "same-origin-allow-popups"));
  return `${lines.join("\n")}\n`;
}

// CLI: `node render-csp-headers.mjs` prints the include to stdout; the
// container entrypoint redirects it to the file nginx.conf includes.
if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.stdout.write(renderCspHeadersConf(process.env));
  } catch (error) {
    if (!(error instanceof CspConfigError)) throw error;
    process.stderr.write(
      `render-csp-headers: ${error.message}; not starting without a Content-Security-Policy\n`
    );
    process.exit(1);
  }
}
