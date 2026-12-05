/**
 * Syntax highlighting, loaded on demand (#1220). highlight.js and its
 * grammars live in `highlight.loader.ts`, imported only here and only
 * dynamically, so a page with no code never downloads them. Until the
 * loader resolves, `useHighlightedHtml` returns null and callers render
 * the code as plain text in the same box: only the token colours arrive
 * later, nothing moves.
 */

import { useEffect, useMemo, useState } from "react";

import type { Highlighter } from "./highlight.loader";

/** The languages an editable code field takes. */
export type CodeLanguage =
  | "json"
  | "json-template"
  | "graphql"
  | "sql"
  | "jsonata";

/** Above this many characters code renders plain: highlighting every keystroke would lag. */
export const HIGHLIGHT_MAX_CHARS = 50_000;

let loaded: Highlighter | null = null;
let loading: Promise<Highlighter> | null = null;

type LoaderModule = { highlighter: Highlighter };

const importLoader = (): Promise<LoaderModule> => import("./highlight.loader");

/**
 * The highlighter, loaded once. A failed load (offline, or a deploy that
 * replaced the chunk) clears the memo, so the next call tries again.
 * `importer` is the chunk import; tests pass a failing one.
 */
export function loadHighlighter(
  importer: () => Promise<LoaderModule> = importLoader
): Promise<Highlighter> {
  if (!loading) {
    loading = importer().then(
      (mod) => {
        loaded = mod.highlighter;
        return loaded;
      },
      (err: unknown) => {
        loading = null;
        throw err;
      }
    );
  }
  return loading;
}

/** The highlighter if it has loaded, so a remount renders highlighted at once. */
export function peekHighlighter(): Highlighter | null {
  return loaded;
}

/** The highlight.js grammar a field's language highlights with. */
const grammarOf = (language: string): string =>
  language === "json-template" ? "json" : language;

/**
 * `code` as highlighted HTML, or null to render it as plain text: no
 * language, the highlighter still loading or failed to load, a language it
 * doesn't know, or code over HIGHLIGHT_MAX_CHARS.
 */
export function useHighlightedHtml(
  code: string,
  language: string | undefined
): string | null {
  const [highlighter, setHighlighter] = useState<Highlighter | null>(
    peekHighlighter
  );
  const wanted = language !== undefined;

  useEffect(() => {
    if (!wanted || highlighter) return;
    let live = true;
    loadHighlighter().then(
      (h) => {
        if (live) setHighlighter(h);
      },
      () => {
        // Stays plain; the next mount tries again.
      }
    );
    return () => {
      live = false;
    };
  }, [wanted, highlighter]);

  return useMemo(() => {
    if (!language || !highlighter || code.length > HIGHLIGHT_MAX_CHARS) {
      return null;
    }
    return highlighter.highlight(code, grammarOf(language));
  }, [code, language, highlighter]);
}
