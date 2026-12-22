/**
 * #1370: search the SQL function library by name or purpose, for the
 * `function_lookup` tool and the Help Functions tab. It ranks with help
 * search's BM25, over the name (weighted 3), aliases (3), description (1) and
 * family (1), the same weights help entries use.
 */
import {
  FUNCTION_LIBRARY,
  findFunction,
  functionSignature,
  isLibraryFunction,
  type LibraryFunction,
  type FunctionEntry,
  type FunctionFamily,
} from "./function-library.js";

import { contentEntrySlug } from "../content/help-categories.util.js";
import {
  HELP_CORPUS,
  helpDocumentUrl,
  searchHelp,
  type HelpDocument,
  type HelpMatch,
  type HelpSurface,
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

// ── Help (#1370) ──────────────────────────────────────────────────────

/** A library function's Help body: its signature, description, example and
 *  when it returns NULL, as the Functions tab shows under its name. */
export const functionHelpBody = (e: LibraryFunction): string =>
  [
    functionSignature(e),
    e.description,
    `Example: ${e.example}`,
    e.nullWhen ? `Returns NULL when: ${e.nullWhen}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

/** One Help entry per library function. Compact (`sql`, `spatial`) entries
 *  are lookup-only and have none. */
export const HELP_FUNCTION_DOCUMENTS: readonly HelpDocument[] =
  FUNCTION_LIBRARY.filter(isLibraryFunction).map((e) => ({
    surface: "function",
    slug: contentEntrySlug(e.name),
    title: e.name,
    body: functionHelpBody(e),
    aliases: e.aliases,
    related: [],
    category: e.family,
  }));

/** Every Help entry, the function library's included: what Help's search box
 *  and `platform_help` rank. */
export const HELP_AND_FUNCTION_CORPUS: readonly HelpDocument[] = [
  ...HELP_CORPUS,
  ...HELP_FUNCTION_DOCUMENTS,
];

/**
 * `searchHelp` over `HELP_AND_FUNCTION_CORPUS`. A query that is a library
 * function's name (any case) puts that function first, as `function_lookup`
 * does: the ranker can't find a name made only of stopwords (IF).
 */
export function searchHelpAndFunctions(
  query: string,
  opts: Omit<NonNullable<Parameters<typeof searchHelp>[1]>, "corpus"> = {}
): HelpMatch<HelpDocument>[] {
  const ranked = searchHelp(query, {
    ...opts,
    limit: undefined,
    corpus: HELP_AND_FUNCTION_CORPUS,
  });
  const named = findFunction(query.trim());
  const doc =
    named && isLibraryFunction(named)
      ? HELP_FUNCTION_DOCUMENTS.find(
          (d) => d.slug === contentEntrySlug(named.name)
        )
      : undefined;
  const eligible =
    doc &&
    (!opts.surfaces || opts.surfaces.includes(doc.surface)) &&
    (!opts.category || opts.category === doc.category);
  const all = eligible
    ? [
        { doc, score: (ranked[0]?.score ?? 0) + 1 },
        ...ranked.filter((m) => m.doc !== doc),
      ]
    : ranked;
  return opts.limit === undefined ? all : all.slice(0, opts.limit);
}

/** The entry an id (`<surface>:<slug>`) names, functions included. */
export function findHelpOrFunctionDocument(
  surface: HelpSurface,
  slug: string
): HelpDocument | undefined {
  return HELP_AND_FUNCTION_CORPUS.find(
    (d) => d.surface === surface && d.slug === slug
  );
}

/** A library function's Help address: the Functions tab, at its entry. */
export function functionHelpUrl(name: string): string {
  return helpDocumentUrl({ surface: "function", slug: contentEntrySlug(name) });
}
