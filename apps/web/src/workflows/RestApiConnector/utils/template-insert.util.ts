/**
 * Inserting a token into a text field at the caret (#1164).
 *
 * - `insertAtCaret`: plain insertion, for `$variables` in a GraphQL query.
 * - `insertJsonPlaceholder`: a pagination placeholder in GraphQL variables,
 *   which take one only as a whole JSON string value. The token is wrapped
 *   in quotes unless the caret already sits between a pair (`"|"`), where
 *   the bare token completes the string.
 */

import type { InsertToken } from "../InsertTokenChips.component";

export type TemplatePlaceholder = "cursor" | "pageNumber";

/** `{{cursor}}` / `{{pageNumber}}`. */
export function placeholderToken(name: TemplatePlaceholder): string {
  return `{{${name}}}`;
}

/** The Variables field's chips. */
export const PLACEHOLDER_TOKENS: InsertToken[] = [
  {
    token: placeholderToken("cursor"),
    description: "the page cursor (null on the first page)",
  },
  {
    token: placeholderToken("pageNumber"),
    description: "the page number, as a number",
  },
];

/** The Query field's chips: the usual pagination arguments. */
export const QUERY_VARIABLE_TOKENS: InsertToken[] = [
  { token: "$first", description: "the page size, for Relay" },
  { token: "$after", description: "the cursor to start after, for Relay" },
  { token: "$page", description: "the page number" },
  { token: "$limit", description: "the page size" },
];

/** The caret's clamped selection in `text`. */
function clampSelection(text: string, start: number, end: number) {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return { from, to };
}

/** `text` with `insert` replacing `[start, end)`, and the caret after it. */
export function insertAtCaret(
  text: string,
  start: number,
  end: number,
  insert: string
): { text: string; caret: number } {
  const { from, to } = clampSelection(text, start, end);
  return {
    text: text.slice(0, from) + insert + text.slice(to),
    caret: from + insert.length,
  };
}

/** A placeholder token inserted as a whole JSON string value. */
export function insertJsonPlaceholder(
  text: string,
  start: number,
  end: number,
  token: string
): { text: string; caret: number } {
  const { from, to } = clampSelection(text, start, end);
  const inQuotes =
    text.slice(0, from).endsWith('"') && text.slice(to).startsWith('"');
  return insertAtCaret(text, from, to, inQuotes ? token : `"${token}"`);
}
