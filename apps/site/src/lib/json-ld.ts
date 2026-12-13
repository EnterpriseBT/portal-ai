/**
 * JSON-LD for an inline `<script type="application/ld+json">` block (#1301).
 *
 * `JSON.stringify` leaves `<` as is, so a value holding `</script>` or
 * `<!--` would end the block in the HTML and the rest would be parsed as
 * markup. Plan names reach these blocks, and operators set them.
 * Replacing `<`, `>` and `&` (and the two JS line separators) with JSON's
 * own `\u` escapes keeps the block valid JSON that parses back to the same
 * value, while nothing in it can close the script or open a comment.
 */
const UNSAFE = /[<>&\u2028\u2029]/g;

const escapeChar = (char: string): string =>
  `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;

export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(UNSAFE, escapeChar);
}
