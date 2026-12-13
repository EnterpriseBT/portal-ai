/**
 * The agent's record tools take `data` keyed by each field mapping's
 * `normalizedKey`, as `station_context` gives it. A key no mapping has used
 * to be dropped without a word, so the agent reported a write that never
 * landed (#1232). This names the unknown keys and the entity's real ones.
 *
 * The REST record routes keep the normalizer's `sourceField` fallback; this
 * check is the agent contract only.
 */
export function unknownDataKeysError(
  mappings: ReadonlyArray<{ normalizedKey: string }>,
  data: Record<string, unknown>
): string | null {
  const keys = mappings.map((m) => m.normalizedKey);
  const unknown = Object.keys(data).filter((k) => !keys.includes(k));
  if (unknown.length === 0) return null;
  const named = unknown.map((k) => `"${k}"`).join(", ");
  return (
    `This entity has no column ${named}; nothing was written. ` +
    `Its columns are: ${keys.join(", ")}. Key data by a column's normalizedKey from station_context.`
  );
}
