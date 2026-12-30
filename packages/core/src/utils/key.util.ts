import { sourceFieldToNormalizedKey } from "@portalai/spreadsheet-parsing";

import { KEY_MAX_LENGTH } from "../contracts/text-limits.contract.js";

/**
 * @keep web forms adopt it in #1481 slice 3
 *
 * The rule every platform key follows (#1481): lowercase letters, digits and
 * underscores, starting with a letter. The contracts still spell the same
 * literal inline; this copy is for forms that check a key before sending it.
 */
export const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * @keep web forms adopt it in #1481 slice 3
 *
 * Turn a label (or name) into the key a form fills in as the user types it
 * (#1481). The result always matches `KEY_PATTERN` and fits
 * `KEY_MAX_LENGTH`, or is `""` when the label has no usable characters, so
 * the form's required check fires instead of a made-up key.
 *
 * Accents are transliterated ("Café" → `cafe`); everything else follows the
 * spreadsheet import's derivation (`sourceFieldToNormalizedKey`): a leading
 * digit gets `f_`, the key is clipped and a trailing `_` trimmed. That
 * function itself is left unchanged, since replayed plans derive their keys
 * through it.
 */
export function labelToKey(text: string): string {
  const base = text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) return "";
  return sourceFieldToNormalizedKey(base);
}

/**
 * @keep web forms adopt it in #1481 slice 3
 *
 * `key`, or `key` + `suffix` when `isReserved(key)`, with the base clipped so
 * the result still fits `KEY_MAX_LENGTH`. A per-object rule on top of
 * `labelToKey` (period sets add `_set`, views `_view`). `""` stays `""`.
 */
export function suffixReservedKey(
  key: string,
  isReserved: (key: string) => boolean,
  suffix: string
): string {
  if (!key || !isReserved(key)) return key;
  const base = key.slice(0, KEY_MAX_LENGTH - suffix.length).replace(/_+$/, "");
  return `${base}${suffix}`;
}
