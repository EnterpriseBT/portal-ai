// The web app's Content-Security-Policy (#1285). One pure builder whose
// output every surface sends as a response header: the Vite dev server
// (vite.config.ts), the residency image's nginx (render-csp-headers.mjs, at
// container start), and CloudFront (print-csp.mjs, in the deploy workflows).
// No surface hand-writes a policy.
//
// The allowed hosts are the browser rows of docs/DEPLOYMENT_SECURITY_REVIEW.md
// §1, decided per install from config the install already sets: the API, the
// identity provider, the upload store, the basemap (BASEMAP_MODE, #910) and
// the Google Picker. csp-browser-egress.guard.test.ts holds the two together.
//
// Plain ESM with no dependencies, like render-config.mjs: it runs under bare
// node inside the nginx runtime image and imports into the jest unit tests.

export class CspConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "CspConfigError";
  }
}

/**
 * CARTO's GL styles (map-config.util.ts) load glyphs, sprites and tilejson
 * from tiles.basemaps.cartocdn.com and vector tiles from tiles-{a..d}; the OSM
 * raster fallback loads from tile.openstreetmap.org.
 */
export const DEFAULT_BASEMAP_ORIGINS = Object.freeze([
  "https://basemaps.cartocdn.com",
  "https://tiles.basemaps.cartocdn.com",
  "https://tiles-a.basemaps.cartocdn.com",
  "https://tiles-b.basemaps.cartocdn.com",
  "https://tiles-c.basemaps.cartocdn.com",
  "https://tiles-d.basemaps.cartocdn.com",
  "https://tile.openstreetmap.org",
]);

/**
 * The Google Sheets connector's Picker (google-picker.util.ts): the gapi and
 * GIS loaders, the userinfo lookup, and the Picker's own frame. GIS's token
 * client is a popup, which no fetch directive governs.
 */
export const GOOGLE_ORIGINS = Object.freeze({
  script: Object.freeze([
    "https://apis.google.com",
    "https://accounts.google.com",
  ]),
  connect: Object.freeze(["https://www.googleapis.com"]),
  frame: Object.freeze(["https://docs.google.com"]),
});

/**
 * The chart sandbox's own policy (#268). Equal to SANDBOX_CSP in
 * sandbox-srcdoc.util.ts (a test holds them together); served as the header
 * of the sandbox document, never as part of the app's policy.
 */
export const CHART_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'";

/**
 * The sandbox document's response header (#1285): its own policy, framed only
 * by the app, and `sandbox allow-scripts`. The document is served from the
 * app's origin, so the iframe's sandbox attribute alone isn't its isolation:
 * opened as a top-level window it would run beside the session. The header's
 * sandbox directive gives it an opaque origin however it is loaded (a <meta>
 * policy can't carry it). Sent with Cross-Origin-Opener-Policy: same-origin.
 */
export const CHART_SANDBOX_HEADER_CSP = `${CHART_SANDBOX_CSP}; frame-ancestors 'self'; sandbox allow-scripts`;

export const DEFAULT_REPORT_PATH = "/api/public/csp-report";

const MODES = ["enforce", "report-only"];
const BASEMAP_MODES = ["default", "custom", "none"];
const GOOGLE_MODES = ["on", "off", "auto"];

/** The origin of a URL (or of a bare host, read as https), or a config error. */
function originOf(value, key) {
  const raw = String(value).trim();
  // A wildcard would let the policy allow hosts nobody listed (`*` becomes
  // `https://*`, every https host), so no input may carry one (#1285).
  if (raw.includes("*")) {
    throw new CspConfigError(
      `${key} may not contain a wildcard: ${JSON.stringify(raw)}; list each origin`
    );
  }
  // A scheme that isn't followed by "//" (`data:`, `javascript:x`) would
  // otherwise read as a bare host; a bare host with a port (`minio:9000`)
  // is fine.
  if (/^[a-z][a-z0-9+.-]*:(?!\/\/|\d)/i.test(raw)) {
    throw new CspConfigError(
      `${key} must be an http(s) origin: ${JSON.stringify(raw)}`
    );
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
    ? raw
    : `https://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new CspConfigError(
      `${key} is not a URL or host: ${JSON.stringify(raw)}`
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CspConfigError(
      `${key} must be an http(s) origin: ${JSON.stringify(raw)}`
    );
  }
  if (!url.host || url.origin === "null") {
    throw new CspConfigError(`${key} has no origin: ${JSON.stringify(raw)}`);
  }
  return url.origin;
}

const present = (value) => typeof value === "string" && value.trim() !== "";

function oneOf(env, key, allowed, fallback) {
  const value = present(env[key]) ? env[key].trim() : fallback;
  if (!allowed.includes(value)) {
    throw new CspConfigError(
      `${key} must be one of ${allowed.join(", ")}; got ${JSON.stringify(value)}`
    );
  }
  return value;
}

/**
 * The origin the browser PUTs presigned uploads to, addressed the way the
 * API's S3 client addresses it (apps/api/src/services/s3.service.ts): an
 * explicit endpoint path-style or virtual-host, else AWS's regional host.
 */
export function uploadOriginFor({
  endpoint,
  bucket,
  region,
  forcePathStyle,
} = {}) {
  if (present(endpoint)) {
    const origin = originOf(endpoint, "UPLOAD_S3_ENDPOINT");
    if (forcePathStyle || !present(bucket) || !isVirtualHostable(bucket)) {
      return origin;
    }
    const url = new URL(origin);
    return `${url.protocol}//${bucket.trim()}.${url.host}`;
  }
  if (!present(bucket) || !present(region)) return null;
  // No endpoint: the API's client ignores forcePathStyle here
  // (buildS3ClientConfig passes it only with an endpoint).
  const host = `s3.${region.trim()}.amazonaws.com`;
  return isVirtualHostable(bucket)
    ? `https://${bucket.trim()}.${host}`
    : `https://${host}`;
}

/**
 * Whether the AWS SDK addresses a bucket as a virtual host: one lowercase DNS
 * label of 3–63 characters (its endpoint rules' isVirtualHostableS3Bucket,
 * without subdomains). Any other name, one with dots included, goes path-style.
 */
function isVirtualHostable(bucket) {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket.trim());
}

/** Read the policy's per-install inputs from an env-like record. */
export function cspInputFromEnv(env = {}) {
  const mode = oneOf(env, "CSP_MODE", MODES, "enforce");

  const apiOrigin = present(env.API_ORIGIN)
    ? originOf(env.API_ORIGIN, "API_ORIGIN")
    : null;

  let identity = null;
  if (present(env.AUTH_PROVIDER) && env.AUTH_PROVIDER.trim() === "oidc") {
    if (!present(env.OIDC_ISSUER)) {
      throw new CspConfigError("AUTH_PROVIDER=oidc needs OIDC_ISSUER");
    }
    // oidc-client-ts renews in an iframe on the issuer when it holds no
    // refresh token (silent_redirect_uri defaults to redirect_uri).
    identity = {
      origin: originOf(env.OIDC_ISSUER, "OIDC_ISSUER"),
      frames: true,
    };
  } else if (present(env.AUTH0_DOMAIN)) {
    // auth0-spa-js v2 with refresh tokens and no fallback never frames.
    identity = {
      origin: originOf(env.AUTH0_DOMAIN, "AUTH0_DOMAIN"),
      frames: false,
    };
  }

  const uploadOrigin = present(env.UPLOAD_ORIGIN)
    ? originOf(env.UPLOAD_ORIGIN, "UPLOAD_ORIGIN")
    : uploadOriginFor({
        endpoint: env.UPLOAD_S3_ENDPOINT,
        bucket: env.UPLOAD_S3_BUCKET,
        region: env.UPLOAD_S3_REGION,
        forcePathStyle:
          String(env.UPLOAD_S3_FORCE_PATH_STYLE).trim() === "true",
      });

  const basemapMode = oneOf(env, "BASEMAP_MODE", BASEMAP_MODES, "default");
  let basemapOrigins = [];
  if (basemapMode === "default") {
    basemapOrigins = [...DEFAULT_BASEMAP_ORIGINS];
  } else if (basemapMode === "custom") {
    if (!present(env.BASEMAP_STYLE_URL)) {
      throw new CspConfigError("BASEMAP_MODE=custom needs BASEMAP_STYLE_URL");
    }
    basemapOrigins = present(env.BASEMAP_HOSTS)
      ? env.BASEMAP_HOSTS.split(",")
          .filter(present)
          .map((host) => originOf(host, "BASEMAP_HOSTS"))
      : [env.BASEMAP_STYLE_URL, env.BASEMAP_STYLE_URL_DARK]
          .filter(present)
          .map((url) => originOf(url, "BASEMAP_STYLE_URL"));
  }

  const googleMode = oneOf(env, "CSP_GOOGLE", GOOGLE_MODES, "auto");
  const google =
    googleMode === "on" ||
    (googleMode === "auto" && present(env.GOOGLE_OAUTH_CLIENT_ID));

  const reportUri = present(env.CSP_REPORT_URI)
    ? env.CSP_REPORT_URI.trim()
    : `${apiOrigin ?? ""}${DEFAULT_REPORT_PATH}`;

  return {
    mode,
    apiOrigin,
    identity,
    uploadOrigin,
    basemapOrigins,
    google,
    reportUri,
  };
}

/** Keywords first, in the order given, then origins de-duplicated and sorted. */
function sources(keywords, origins) {
  const unique = [...new Set(origins.filter(Boolean))].sort();
  return [...keywords, ...unique].join(" ");
}

/** Build the policy header for one install. */
export function buildCsp(input) {
  const google = input.google
    ? GOOGLE_ORIGINS
    : { script: [], connect: [], frame: [] };
  const dev = input.dev ?? { inlineScriptHashes: [], hmrOrigins: [] };
  const identity = input.identity;

  const directives = [
    ["default-src", sources(["'self'"], [])],
    [
      "script-src",
      sources(
        ["'self'", ...dev.inlineScriptHashes.map((hash) => `'${hash}'`)],
        google.script
      ),
    ],
    ["style-src", sources(["'self'", "'unsafe-inline'"], [])],
    ["img-src", sources(["'self'", "data:", "blob:"], input.basemapOrigins)],
    ["font-src", sources(["'self'"], [])],
    [
      "connect-src",
      sources(
        ["'self'"],
        [
          input.apiOrigin,
          identity?.origin,
          input.uploadOrigin,
          ...input.basemapOrigins,
          ...google.connect,
          ...dev.hmrOrigins,
        ]
      ),
    ],
    [
      "frame-src",
      sources(
        ["'self'"],
        [identity?.frames ? identity.origin : null, ...google.frame]
      ),
    ],
    ["worker-src", sources(["'self'", "blob:"], [])],
    ["object-src", "'none'"],
    ["base-uri", "'none'"],
    ["form-action", "'self'"],
    // An OIDC issuer's silent renew iframe lands back on the app's own origin
    // (redirect_uri), so the app may frame itself then; otherwise nothing may.
    ["frame-ancestors", input.identity?.frames ? "'self'" : "'none'"],
  ];
  if (input.reportUri) {
    directives.push(["report-uri", input.reportUri], ["report-to", "csp"]);
  }

  return {
    name:
      input.mode === "report-only"
        ? "Content-Security-Policy-Report-Only"
        : "Content-Security-Policy",
    value: directives.map(([name, value]) => `${name} ${value}`).join("; "),
    reportingEndpoints: input.reportUri ? `csp="${input.reportUri}"` : null,
  };
}
