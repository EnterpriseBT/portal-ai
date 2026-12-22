import type { HelpSurface } from "@portalai/core/content";
import { searchHelpAndFunctions } from "@portalai/core/registries";

/**
 * Help page search order (#1049): the entries help search ranks for `query`,
 * in its order (the same ranker the assistant's help tool uses), followed by
 * any other entries a substring search matched, so nothing the page listed
 * before help search is lost. With no ranked match (no query, or a word
 * still being typed) it's the substring matches alone.
 */
export function orderBySearch<T extends object>(
  entries: readonly T[],
  slugOf: (entry: T) => string,
  surface: HelpSurface,
  query: string,
  category: string | undefined,
  substringMatches: readonly T[]
): T[] {
  // #1370: over the help content and the function library together, as
  // `platform_help` ranks them.
  const matches = searchHelpAndFunctions(query, {
    surfaces: [surface],
    category,
  });
  if (matches.length === 0) return [...substringMatches];
  const bySlug = new Map(entries.map((e) => [slugOf(e), e]));
  const ranked = matches.flatMap((m) => bySlug.get(m.doc.slug) ?? []);
  const seen = new Set(ranked);
  return [...ranked, ...substringMatches.filter((e) => !seen.has(e))];
}
