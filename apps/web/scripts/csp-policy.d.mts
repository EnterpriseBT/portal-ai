// Type declaration for the dependency-free csp-policy.mjs (#1285), so the
// jest tests and vite.config.ts importing it type-check. The implementation
// is plain ESM JS because it runs under bare node inside the nginx image.

export type CspMode = "enforce" | "report-only";

export interface CspInput {
  mode: CspMode;
  /** null ⇒ the API is same-origin (/api). */
  apiOrigin: string | null;
  /** frames: the provider may renew the session in an iframe (OIDC). */
  identity: { origin: string; frames: boolean } | null;
  uploadOrigin: string | null;
  /** [] for BASEMAP_MODE=none. */
  basemapOrigins: string[];
  google: boolean;
  /** Absolute, or a same-origin path; null sends no reports. */
  reportUri: string | null;
  dev?: { inlineScriptHashes: string[]; hmrOrigins: string[] };
}

export interface CspHeaders {
  name: "Content-Security-Policy" | "Content-Security-Policy-Report-Only";
  value: string;
  /** The Reporting-Endpoints header value, `csp="<reportUri>"`. */
  reportingEndpoints: string | null;
}

export declare class CspConfigError extends Error {}

export declare const DEFAULT_BASEMAP_ORIGINS: readonly string[];
export declare const GOOGLE_ORIGINS: {
  readonly script: readonly string[];
  readonly connect: readonly string[];
  readonly frame: readonly string[];
};
export declare const CHART_SANDBOX_CSP: string;
export declare const CHART_SANDBOX_HEADER_CSP: string;
export declare const DEFAULT_REPORT_PATH: string;

export declare function uploadOriginFor(s3?: {
  endpoint?: string;
  bucket?: string;
  region?: string;
  forcePathStyle?: boolean;
}): string | null;

export declare function cspInputFromEnv(
  env?: Record<string, string | undefined>
): CspInput;

export declare function buildCsp(input: CspInput): CspHeaders;
