/**
 * Every external host the browser may reach, classified (#613, #1285).
 * Shared by the two browser-egress guards:
 *
 * - `subprocessor-browser-egress.guard.test.ts` holds the hosts the web
 *   source names to the public subprocessor list;
 * - `csp-browser-egress.guard.test.ts` holds the hosts the
 *   Content-Security-Policy can allow to the same list, and the policy's
 *   inputs to the security review's browser rows.
 */
import { SUBPROCESSORS, type SubprocessorId } from "@portalai/core/content";

import { buildCsp, cspInputFromEnv } from "../../scripts/csp-policy.mjs";

export type HostClass = SubprocessorId | { notSubprocessor: string };

/** Reached from the browser, and a published subprocessor. */
export const HOSTS: Record<string, HostClass> = {
  "basemaps.cartocdn.com": "carto",
  // The CARTO styles' glyphs, sprites, tilejson and tiles (#1285).
  "tiles.basemaps.cartocdn.com": "carto",
  "tiles-a.basemaps.cartocdn.com": "carto",
  "tiles-b.basemaps.cartocdn.com": "carto",
  "tiles-c.basemaps.cartocdn.com": "carto",
  "tiles-d.basemaps.cartocdn.com": "carto",
  "tile.openstreetmap.org": "openstreetmap",
  "apis.google.com": "google",
  "accounts.google.com": "google",
  "www.googleapis.com": "google",
  // The Google Picker's own frame (#1285); no source names it.
  "docs.google.com": "google",
  "www.portalsai.io": { notSubprocessor: "our own marketing site" },
  "api-dev.portalsai.io": {
    notSubprocessor: "our own API, named in a code comment",
  },
  "api.example.com": {
    notSubprocessor: "placeholder text in a form field; never fetched",
  },
  "docs.jsonata.org": {
    notSubprocessor: "a documentation link the user may follow; sends no data",
  },
};

/**
 * Hosts whose name varies per env or tenant, classified by pattern. The
 * policy names the exact host for each install; only the guard generalizes.
 */
const HOST_PATTERNS: [RegExp, HostClass][] = [
  // The upload bucket's presigned PUT (AWS S3, regional virtual-host).
  [/^[a-z0-9.-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/, "aws"],
  [/^s3\.[a-z0-9-]+\.amazonaws\.com$/, "aws"],
  // The SaaS Auth0 tenant (VITE_AUTH0_DOMAIN / AUTH0_DOMAIN).
  [/^[a-z0-9-]+(\.[a-z0-9-]+)?\.auth0\.com$/, "auth0"],
  // Operator-configured hosts in the guard's sample installs below: a
  // residency install's own issuer, object store, tile server and API.
  [
    /\.example\.test$/,
    { notSubprocessor: "the operator's own host, set in its install config" },
  ],
];

export function classifyHost(host: string): HostClass | undefined {
  if (host in HOSTS) return HOSTS[host];
  return HOST_PATTERNS.find(([pattern]) => pattern.test(host))?.[1];
}

/**
 * Sample installs covering every branch of the policy's inputs: SaaS (every
 * vector on), residency OIDC with custom basemap and an S3-compatible store,
 * and residency with no basemap and nothing optional.
 */
export const SAMPLE_INSTALLS: Record<string, Record<string, string>> = {
  saas: {
    API_ORIGIN: "https://api-dev.portalsai.io",
    AUTH0_DOMAIN: "portalai-dev.us.auth0.com",
    UPLOAD_S3_BUCKET: "portalai-dev-uploads",
    UPLOAD_S3_REGION: "us-east-1",
    BASEMAP_MODE: "default",
    CSP_GOOGLE: "on",
  },
  residencyCustom: {
    AUTH_PROVIDER: "oidc",
    OIDC_ISSUER: "https://idp.example.test/realms/portal",
    UPLOAD_S3_ENDPOINT: "https://s3.example.test",
    UPLOAD_S3_BUCKET: "portalai-uploads",
    UPLOAD_S3_FORCE_PATH_STYLE: "true",
    BASEMAP_MODE: "custom",
    BASEMAP_STYLE_URL: "https://tiles.example.test/style.json",
    GOOGLE_OAUTH_CLIENT_ID: "configured",
  },
  residencyMinimal: {
    AUTH_PROVIDER: "oidc",
    OIDC_ISSUER: "https://idp.example.test",
    BASEMAP_MODE: "none",
  },
};

/** Every external host the policy allows across the sample installs. */
export function cspEmittableHosts(): Set<string> {
  const hosts = new Set<string>();
  for (const env of Object.values(SAMPLE_INSTALLS)) {
    const { value } = buildCsp(cspInputFromEnv(env));
    for (const m of value.matchAll(/\b[a-z]+:\/\/([a-z0-9.-]+(?::\d+)?)/gi)) {
      hosts.add(m[1]);
    }
  }
  return hosts;
}

/** Subprocessors that say the browser reaches them. */
export const browserSubprocessors = (): Set<SubprocessorId> =>
  new Set(
    SUBPROCESSORS.filter((s) => s.reachedBy.includes("browser")).map(
      (s) => s.id
    )
  );
