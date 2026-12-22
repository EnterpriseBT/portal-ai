/**
 * #1370: search the SQL function library by name or purpose, for the
 * `function_lookup` tool and the Help Functions tab. It ranks with help
 * search's BM25, over the name (weighted 3), aliases (3), description (1) and
 * family (1), the same weights help entries use.
 */
import {
  FUNCTION_LIBRARY,
  findFunction,
  type FunctionEntry,
  type FunctionFamily,
} from "./function-library.js";

import { contentEntrySlug } from "../content/help-categories.util.js";
import {
  searchHelp,
  type RankedDocument,
} from "../content/help-search.util.js";

export interface FunctionMatch {
  entry: FunctionEntry;
  score: number;
}

const toDocument = (e: FunctionEntry): RankedDocument => ({
  surface: "function",
  slug: contentEntrySlug(e.name),
  title: e.name.replace(/_/g, " "),
  body: e.description,
  aliases: [e.name, ...e.aliases],
  related: [e.family],
});

/** The function corpus, built once from the registry. */
export const FUNCTION_CORPUS: readonly RankedDocument[] =
  FUNCTION_LIBRARY.map(toDocument);

/** Added when the query is one of a function's aliases, give or take case
 *  and punctuation; help search's `exactTitleBonus`, for aliases. */
const EXACT_ALIAS_BONUS = 10;

const BY_SLUG = new Map(
  FUNCTION_LIBRARY.map((e) => [contentEntrySlug(e.name), e] as const)
);

/**
 * Rank functions for a query, best first. A function the query names exactly
 * (its name or SQL name, any case) always comes first.
 */
export function searchFunctions(
  query: string,
  opts: { family?: FunctionFamily; limit?: number } = {}
): FunctionMatch[] {
  const exact = findFunction(query.trim());
  // A query that is one of a function's phrasings ("net present value") picks
  // it over one whose phrasing only contains it ("net present value dates").
  const querySlug = contentEntrySlug(query);
  const ranked = searchHelp(query, { corpus: FUNCTION_CORPUS })
    .map((m) => ({
      entry: BY_SLUG.get(m.doc.slug)!,
      score:
        m.score +
        (m.doc.aliases.some((a) => contentEntrySlug(a) === querySlug)
          ? EXACT_ALIAS_BONUS
          : 0),
    }))
    .filter((m) => m.entry !== exact)
    .sort((a, b) => b.score - a.score);
  const all: FunctionMatch[] = exact
    ? [{ entry: exact, score: Infinity }, ...ranked]
    : ranked;
  const inFamily = opts.family
    ? all.filter((m) => m.entry.family === opts.family)
    : all;
  return opts.limit === undefined ? inFamily : inFamily.slice(0, opts.limit);
}
