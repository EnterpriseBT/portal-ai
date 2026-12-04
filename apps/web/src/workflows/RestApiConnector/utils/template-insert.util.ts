/**
 * Inserting a pagination placeholder into a JSON text field at the caret
 * (#1164). GraphQL variables take a placeholder only as a whole JSON string
 * value, so the token is wrapped in quotes unless the caret already sits
 * between a pair (`"|"`), where the bare token completes the string.
 */

export type TemplatePlaceholder = "cursor" | "pageNumber";

export const TEMPLATE_PLACEHOLDERS: TemplatePlaceholder[] = [
  "cursor",
  "pageNumber",
];

/** `{{cursor}}` / `{{pageNumber}}`. */
export function placeholderToken(name: TemplatePlaceholder): string {
  return `{{${name}}}`;
}

/**
 * `text` with the placeholder replacing the selection `[start, end)`, and
 * the caret position just after what was inserted.
 */
export function insertJsonPlaceholder(
  text: string,
  start: number,
  end: number,
  name: TemplatePlaceholder
): { text: string; caret: number } {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  const before = text.slice(0, from);
  const after = text.slice(to);
  const token = placeholderToken(name);
  const insert =
    before.endsWith('"') && after.startsWith('"') ? token : `"${token}"`;
  return { text: before + insert + after, caret: from + insert.length };
}
