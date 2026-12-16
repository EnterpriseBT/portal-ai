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

export const ConnectorTypesConfig = {
  active(): ReadonlySet<ConnectorSlug> {
    return parseConnectorTypes(environment.CONNECTOR_TYPES);
  },

  isActive(slug: string): boolean {
    return isConnectorSlug(slug) && ConnectorTypesConfig.active().has(slug);
  },
};
