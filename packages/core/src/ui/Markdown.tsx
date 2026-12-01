import React, { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import Link from "@mui/material/Link";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";

import { VisuallyHidden } from "./VisuallyHidden.js";

/** The level a markdown `#` heading renders at. Never 1: the page owns it. */
export type MarkdownHeadingBase = 2 | 3 | 4 | 5 | 6;

export interface MarkdownProps {
  /** The markdown source. Partial or malformed input renders without
   *  throwing (a streaming answer is often mid-fence). */
  source: string;
  /** "compact": body2 paragraphs and tight spacing (the Help glossary). */
  density?: "default" | "compact";
  /** The rendered level of a markdown `#` heading. Default 2, so the page
   *  keeps its only `h1` (#797). */
  headingBase?: MarkdownHeadingBase;
  /** "example": the glossary's italic example line. */
  tone?: "default" | "example";
}

/**
 * #1138: the level a markdown heading of `depth` (1–6) renders at, from
 * `base`: `#` is the base level, each `#` more one deeper, capped at h6.
 */
export function markdownHeadingLevel(
  depth: number,
  base: MarkdownHeadingBase = 2
): MarkdownHeadingBase {
  return Math.min(6, Math.max(base, depth + base - 1)) as MarkdownHeadingBase;
}

/**
 * #1138: whether a link leaves the app, i.e. an absolute http(s) URL on
 * another origin. Relative URLs, fragments (`#fn-1`) and non-web schemes
 * (`mailto:`) stay in the same tab.
 */
export function isExternalHref(
  href: string,
  origin: string = typeof window === "undefined" ? "" : window.location.origin
): boolean {
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    return new URL(href).origin !== origin;
  } catch {
    return false;
  }
}

const HEADING_DEPTHS = [1, 2, 3, 4, 5, 6] as const;

// ── Code blocks (#1138) ─────────────────────────────────────────────

export interface MarkdownCodeProps {
  /** The block's text, its trailing newline trimmed. */
  code: string;
  /** The fence's language, lowercased, else null (indented or unlabelled). */
  language: string | null;
  /** "Code" or "Code: <language>": names the block's scroll region. */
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

/** The parts of a syntax-tree node read here (hast, structurally). */
interface TreeNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown };
  children?: TreeNode[];
}

/** A node's text, depth first. */
function treeText(node: TreeNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(treeText).join("");
}

/** The first descendant element with `tagName`, depth first. */
function findTag(
  node: TreeNode | undefined,
  tag: string
): TreeNode | undefined {
  for (const child of node?.children ?? []) {
    if (child.tagName === tag) return child;
    const found = findTag(child, tag);
    if (found) return found;
  }
  return undefined;
}

/** A `pre`'s code, its language (from `language-*`) and its region name. */
function codeBlockProps(pre: TreeNode | undefined): MarkdownCodeProps {
  const code = findTag(pre, "code");
  const classes = code?.properties?.className;
  const languageClass = (Array.isArray(classes) ? classes : [])
    .map(String)
    .find((c) => c.startsWith("language-"));
  const language = languageClass
    ? languageClass.slice("language-".length).toLowerCase()
    : null;
  return {
    code: treeText(code).replace(/\n$/, ""),
    language,
    label: language ? `Code: ${language}` : "Code",
  };
}

const CodeBlock: React.FC<MarkdownCodeProps> = (props) =>
  codeRenderer ? (
    <>{codeRenderer(props)}</>
  ) : (
    // Scrolls, so it's a focusable named region (WCAG 2.1.1). Its colours
    // and focus ring come from the theme's [data-code-block] rules.
    <Box
      component="pre"
      data-code-block=""
      role="region"
      tabIndex={0}
      aria-label={props.label}
    >
      <code>{props.code}</code>
    </Box>
  );

type CellAlign = "left" | "center" | "right";
/** GFM column alignment, which react-markdown passes as a text-align style. */
const cellAlign = (style: unknown): CellAlign | undefined => {
  const align = (style as { textAlign?: string } | undefined)?.textAlign;
  return align === "left" || align === "center" || align === "right"
    ? align
    : undefined;
};

/** A link, opening an external one in a new tab and saying so (#1138). */
const MarkdownLink: React.FC<{
  href: string;
  children: React.ReactNode;
}> = ({ href, children }) =>
  isExternalHref(href) ? (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </Link>
  ) : (
    <Link href={href}>{children}</Link>
  );

/** The element map for a given heading base. Built once per base. */
function buildComponents(
  headingBase: MarkdownHeadingBase,
  density: "default" | "compact"
): Components {
  const headings = Object.fromEntries(
    HEADING_DEPTHS.map((depth) => {
      const level = markdownHeadingLevel(depth, headingBase);
      const Heading: Components["h1"] = ({ node: _node, ...props }) => (
        <Typography variant={`h${level}`} component={`h${level}`} {...props} />
      );
      return [`h${depth}`, Heading];
    })
  ) as Components;
  return {
    ...headings,
    p: ({ node: _node, ...props }) => (
      <Typography
        variant={density === "compact" ? "body2" : "body1"}
        component="p"
        {...props}
      />
    ),
    // An unsafe URL arrives emptied by react-markdown's urlTransform, so
    // it renders as its text rather than a dead or dangerous link.
    a: ({ href, children }) =>
      href ? (
        <MarkdownLink href={href}>{children}</MarkdownLink>
      ) : (
        <>{children}</>
      ),
    // #1138: never an <img>. Loading it would fetch a URL the agent wrote
    // (a tracking pixel, new browser egress), so it's a link to it.
    img: ({ src, alt }) => {
      const url = typeof src === "string" ? src : "";
      if (!url) return <>{alt ?? ""}</>;
      return <MarkdownLink href={url}>{`Image: ${alt || url}`}</MarkdownLink>;
    },
    // Inline code. A block's <code> never renders through here: its <pre>
    // renders the block whole, from the syntax tree.
    code: ({ node: _node, className, children }) => (
      <Typography component="code" variant="monospace" className={className}>
        {children}
      </Typography>
    ),
    pre: ({ node }) => (
      <CodeBlock {...codeBlockProps(node as unknown as TreeNode)} />
    ),
    // A table scrolls inside a focusable region named by its first header,
    // so a wide one never widens the page (WCAG 1.4.10, 2.1.1).
    table: ({ node, children }) => {
      const firstHeader = treeText(findTag(node as unknown as TreeNode, "th"));
      return (
        <TableContainer
          role="region"
          tabIndex={0}
          aria-label={firstHeader ? `Table: ${firstHeader}` : "Table"}
        >
          <Table size="small">{children}</Table>
        </TableContainer>
      );
    },
    thead: ({ children }) => <TableHead>{children}</TableHead>,
    tbody: ({ children }) => <TableBody>{children}</TableBody>,
    tr: ({ children }) => <TableRow>{children}</TableRow>,
    th: ({ style, children }) => (
      <TableCell component="th" scope="col" align={cellAlign(style)}>
        {children}
      </TableCell>
    ),
    td: ({ style, children }) => (
      <TableCell align={cellAlign(style)}>{children}</TableCell>
    ),
    hr: () => <Divider />,
  };
}

/**
 * Markdown, rendered through themed MUI elements (#1138). Every caller gets
 * the same parsing (CommonMark + GFM, raw HTML off, unsafe URLs neutralised
 * by react-markdown's default `urlTransform`) and the same `data-markdown`
 * root the theme styles. Headings start at `headingBase`, so a portal
 * answer's `#` is an `h2` under the page's `h1`.
 */
export const Markdown: React.FC<MarkdownProps> = ({
  source,
  density = "default",
  headingBase = 2,
  tone = "default",
}) => {
  const components = useMemo(
    () => buildComponents(headingBase, density),
    [headingBase, density]
  );
  return (
    <Box data-markdown="" data-density={density} data-tone={tone}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </Box>
  );
};

export default Markdown;
