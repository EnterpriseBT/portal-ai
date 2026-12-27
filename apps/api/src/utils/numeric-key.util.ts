/**
 * #1441: a key a number column can be matched on: what Postgres's numeric
 * input accepts, without NaN and Infinity. Its own module, so the tests that
 * mock the bulk-transform service don't have to stand it in.
 */
export function isNumericKey(key: string): boolean {
  return /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,3})?\s*$/.test(key);
}
