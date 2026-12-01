import React from "react";
import Box from "@mui/material/Box";

export interface MarkdownCodeProps {
  /** The block's text, its trailing newline trimmed. */
  code: string;
  /** The fence's language, lowercased, else null (indented or unlabelled). */
  language: string | null;
  /** Names the block's scroll region: "Code (<language>): <first line>",
   *  or "Code: <first line>" with no language, so several blocks in one
   *  answer don't share a name. */
  label: string;
}

/** Renders a fenced or indented code block (web: syntax highlighting). */
export type MarkdownCodeRenderer = (
  props: MarkdownCodeProps
) => React.ReactNode;

let codeRenderer: MarkdownCodeRenderer | null = null;

/**
 * Register (or, with null, clear) the renderer for code blocks, as
 * `registerBlockRenderer` does for blocks: core can't import web's
 * highlighter, so web registers it at bootstrap. Without one, a block
 * renders as a themed `pre[data-code-block]` region.
 */
export function registerMarkdownCodeRenderer(
  renderer: MarkdownCodeRenderer | null
): void {
  codeRenderer = renderer;
}

/** Whether a code-block renderer is registered (as `hasBlockRenderer`). */
export function hasMarkdownCodeRenderer(): boolean {
  return codeRenderer !== null;
}

/**
 * A markdown code block (#1138): the registered renderer's, else core's own
 * `pre`. Core's scrolls, so it's a focusable named region (WCAG 2.1.1). Its
 * colours and focus ring come from the theme's `[data-code-block]` rules,
 * its padding from `[data-markdown] pre[data-markdown-code]` (only core's:
 * web's HighlightedCode reserves its own room for its copy button).
 */
export const MarkdownCodeBlock: React.FC<MarkdownCodeProps> = (props) =>
  codeRenderer ? (
    <>{codeRenderer(props)}</>
  ) : (
    <Box
      component="pre"
      data-code-block=""
      data-markdown-code=""
      role="region"
      tabIndex={0}
      aria-label={props.label}
    >
      <code>{props.code}</code>
    </Box>
  );

export default MarkdownCodeBlock;
