/**
 * Content-Security-Policy violation reports (#1285), reduced to what one log
 * line needs. Browsers send two shapes to the web app's `report-uri` /
 * `report-to` endpoint:
 *
 * - the legacy `report-uri` body, `{ "csp-report": { "document-uri", … } }`
 *   (`application/csp-report`);
 * - the Reporting API's batch, `[{ type: "csp-violation", body: {
 *   documentURL, … } }]` (`application/reports+json`).
 *
 * Every field is attacker-controlled (the endpoint is anonymous), so only
 * known fields are read, strings are capped, URLs lose their query and
 * fragment (which can carry tokens), and a batch is cut to a fixed size.
 */

export const CSP_REPORT_MAX_ENTRIES = 20;
const MAX_STRING = 512;

export interface CspViolationSummary {
  documentUri: string | null;
  blockedUri: string | null;
  effectiveDirective: string | null;
  disposition: string | null;
  sourceFile: string | null;
  lineNumber: number | null;
}

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === "string" ? value.slice(0, MAX_STRING) : null;

/** A URL without its query or fragment; other values ("inline", "eval") as-is. */
const url = (value: unknown): string | null => {
  const raw = text(value);
  if (raw === null) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return raw;
    return `${parsed.origin}${parsed.pathname}`.slice(0, MAX_STRING);
  } catch {
    return raw;
  }
};

const integer = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;

function fromLegacy(report: Fields): CspViolationSummary {
  const violated = text(report["violated-directive"]);
  return {
    documentUri: url(report["document-uri"]),
    blockedUri: url(report["blocked-uri"]),
    effectiveDirective:
      text(report["effective-directive"]) ??
      (violated ? (violated.split(/\s+/)[0] ?? null) : null),
    disposition: text(report.disposition),
    sourceFile: url(report["source-file"]),
    lineNumber: integer(report["line-number"]),
  };
}

function fromReportingApi(body: Fields): CspViolationSummary {
  return {
    documentUri: url(body.documentURL),
    blockedUri: url(body.blockedURL),
    effectiveDirective: text(body.effectiveDirective),
    disposition: text(body.disposition),
    sourceFile: url(body.sourceFile),
    lineNumber: integer(body.lineNumber),
  };
}

/**
 * The violations a report body carries, at most `CSP_REPORT_MAX_ENTRIES`;
 * null when the body is neither shape. A batch with no CSP violation in it
 * (another report type) is a valid, empty result.
 */
export function summarizeCspReports(
  body: unknown
): CspViolationSummary[] | null {
  if (Array.isArray(body)) {
    return body
      .filter(
        (entry): entry is { body: Fields } =>
          isObject(entry) &&
          entry.type === "csp-violation" &&
          isObject(entry.body)
      )
      .slice(0, CSP_REPORT_MAX_ENTRIES)
      .map((entry) => fromReportingApi(entry.body));
  }
  if (isObject(body) && isObject(body["csp-report"])) {
    return [fromLegacy(body["csp-report"])];
  }
  return null;
}
