/**
 * Escaping for email content (#1184). Every value a user controls (an
 * organization name, an inviter's name) goes through `escapeHtml` before it
 * reaches an HTML part, and through `headerSafe` before it reaches a header.
 */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Longest header value we emit; a subject past it is cut with an ellipsis. */
export const MAX_HEADER_LENGTH = 200;

/**
 * One header line: control characters (CR and LF included) become spaces, runs
 * of whitespace collapse, and the value is capped at `MAX_HEADER_LENGTH`. A
 * name can't start a second header or a body.
 */
export function headerSafe(value: string): string {
  const flat = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > MAX_HEADER_LENGTH
    ? `${flat.slice(0, MAX_HEADER_LENGTH - 1)}…`
    : flat;
}

/** One name inside a header (a subject), capped so the rest still fits. */
export const MAX_HEADER_NAME_LENGTH = 60;

export function headerName(value: string): string {
  const flat = headerSafe(value);
  return flat.length > MAX_HEADER_NAME_LENGTH
    ? `${flat.slice(0, MAX_HEADER_NAME_LENGTH - 1)}…`
    : flat;
}
