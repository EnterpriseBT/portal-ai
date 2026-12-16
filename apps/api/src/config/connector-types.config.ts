import { environment } from "../environment.js";

/**
 * The install's active connector types (#1276).
 *
 * `CONNECTOR_TYPES` is an allowlist of connector slugs: the types it names
 * are active and every other type is inactive. Unset means all of them, the
 * SaaS default. A residency install sets it to keep data sources its
 * customer doesn't permit out of the install.
 *
 * The seed writes each `connector_definitions.is_active` from this on every
 * `db:seed` / `db:upgrade`, and the runtime checks read that row, so the API
 * and the worker agree. A value that is set but names nothing, or names an
 * unknown type, refuses boot and upgrade: a typo must never silently offer a
 * type, or silently offer none.
 *
 * Methods read `environment` on each call (no module-load caching), so tests
 * can vary it.
 */

export const CONNECTOR_SLUGS = [
  "sandbox",
  "file-upload",
  "google-sheets",
  "microsoft-excel",
  "rest-api",
] as const;

export type ConnectorSlug = (typeof CONNECTOR_SLUGS)[number];

export class ConnectorTypesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectorTypesConfigError";
  }
}

const isConnectorSlug = (value: string): value is ConnectorSlug =>
  (CONNECTOR_SLUGS as readonly string[]).includes(value);

/** Parse a `CONNECTOR_TYPES` value; throws `ConnectorTypesConfigError`. */
export function parseConnectorTypes(
  raw: string | undefined
): ReadonlySet<ConnectorSlug> {
  if (raw === undefined) return new Set(CONNECTOR_SLUGS);
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    throw new ConnectorTypesConfigError(
      "CONNECTOR_TYPES is set but names no connector type"
    );
  }
  const active = new Set<ConnectorSlug>();
  for (const entry of entries) {
    if (!isConnectorSlug(entry)) {
      throw new ConnectorTypesConfigError(
        `CONNECTOR_TYPES: unknown connector type "${entry}"; expected one of ${CONNECTOR_SLUGS.join(", ")}`
      );
    }
    active.add(entry);
  }
  return active;
}

/**
 * #1362: the settings each type's flow needs. An offered type missing any of
 * them shows Connect and then fails partway, so boot and the seed refuse
 * instead (`assertOfferedTypesConfigured`).
 */
export const REQUIRED_SETTINGS = {
  sandbox: [],
  "file-upload": ["UPLOAD_S3_BUCKET"],
  "google-sheets": [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GOOGLE_OAUTH_REDIRECT_URI",
    "GOOGLE_PICKER_API_KEY",
    "GOOGLE_CLOUD_PROJECT_NUMBER",
    "OAUTH_STATE_SECRET",
  ],
  "microsoft-excel": [
    "MICROSOFT_OAUTH_CLIENT_ID",
    "MICROSOFT_OAUTH_CLIENT_SECRET",
    "MICROSOFT_OAUTH_REDIRECT_URI",
    "OAUTH_STATE_SECRET",
  ],
  "rest-api": [],
} as const satisfies Record<
  ConnectorSlug,
  readonly (keyof typeof environment)[]
>;

/**
 * #1362: throws `ConnectorTypesConfigError` for the first offered type with a
 * blank or missing required setting, naming every one it lacks. Unset
 * CONNECTOR_TYPES offers all five, so all five are checked.
 */
export function assertOfferedTypesConfigured(
  active: ReadonlySet<ConnectorSlug>,
  env: Readonly<Record<string, unknown>> = environment
): void {
  for (const slug of CONNECTOR_SLUGS) {
    if (!active.has(slug)) continue;
    const missing = REQUIRED_SETTINGS[slug].filter((key) => {
      const value = env[key];
      return typeof value !== "string" || value.trim() === "";
    });
    if (missing.length > 0) {
      throw new ConnectorTypesConfigError(
        `CONNECTOR_TYPES offers ${slug}, but ${missing.join(", ")} ` +
          `${missing.length === 1 ? "is" : "are"} not set; set ` +
          `${missing.length === 1 ? "it" : "them"} or leave ${slug} out of CONNECTOR_TYPES`
      );
    }
  }
}

/** A catalog row whose `is_active` disagrees with the setting. */
export interface ConnectorTypeDrift {
  slug: ConnectorSlug;
  isActive: boolean;
  expected: boolean;
}

/**
 * #1276: the catalog rows that disagree with the setting. The runtime reads
 * the rows, so a setting changed without `db:seed` / `db:upgrade` would keep
 * offering a type it leaves out; boot refuses while this is non-empty. A
 * missing row (the seed hasn't run) and an unknown slug aren't drift.
 */
export function connectorTypeDrift(
  rows: ReadonlyArray<{ slug: string; isActive: boolean }>,
  active: ReadonlySet<ConnectorSlug>
): ConnectorTypeDrift[] {
  const drift: ConnectorTypeDrift[] = [];
  for (const row of rows) {
    if (!isConnectorSlug(row.slug)) continue;
    const expected = active.has(row.slug);
    if (row.isActive !== expected) {
      drift.push({ slug: row.slug, isActive: row.isActive, expected });
    }
  }
  return drift.sort(
    (a, b) => CONNECTOR_SLUGS.indexOf(a.slug) - CONNECTOR_SLUGS.indexOf(b.slug)
  );
}

/** #1276: boot refuses while the catalog rows disagree with the setting. */
export class ConnectorTypesOutOfSyncError extends Error {
  constructor(readonly drift: ConnectorTypeDrift[]) {
    super(
      "The connector catalog doesn't match CONNECTOR_TYPES: " +
        drift
          .map((d) =>
            d.expected
              ? `${d.slug} is listed but inactive`
              : `${d.slug} is active but not listed`
          )
          .join("; ") +
        ". Run db:upgrade (or db:seed) to apply the setting."
    );
    this.name = "ConnectorTypesOutOfSyncError";
  }
}

export const ConnectorTypesConfig = {
  active(): ReadonlySet<ConnectorSlug> {
    return parseConnectorTypes(environment.CONNECTOR_TYPES);
  },

  isActive(slug: string): boolean {
    return isConnectorSlug(slug) && ConnectorTypesConfig.active().has(slug);
  },
};
