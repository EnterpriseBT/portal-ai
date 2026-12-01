import React, { useId, useMemo } from "react";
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
  const text = treeText(code).replace(/\n$/, "");
  const firstLine = (text.split("\n").find((line) => line.trim()) ?? "")
    .trim()
    .slice(0, 40);
  const kind = language ? `Code (${language})` : "Code";
  return {
    code: text,
    language,
    label: firstLine ? `${kind}: ${firstLine}` : kind,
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

// ── Footnotes (#1138) ──────────────────────────────────────────────

/** The id GFM gives the footnotes' label, which refs describe themselves by. */
const FOOTNOTE_LABEL_ID = "footnote-label";

/** The parts of a hast element the footnote step rewrites. */
interface PropsNode {
  type: string;
  properties?: { id?: unknown; ariaDescribedBy?: unknown };
  children?: PropsNode[];
}

/**
 * A rehype step that prefixes the footnote label's id, and each reference's
 * `aria-describedby` to it. `clobberPrefix` covers the notes' own ids but
 * not this one, so two answers on one page would share `footnote-label`.
 */
const prefixFootnoteLabel = (prefix: string) => () => (tree: PropsNode) => {
  const visit = (node: PropsNode) => {
    const props = node.properties;
    if (props) {
      if (props.id === FOOTNOTE_LABEL_ID) props.id = prefix + FOOTNOTE_LABEL_ID;
      if (Array.isArray(props.ariaDescribedBy)) {
        props.ariaDescribedBy = props.ariaDescribedBy.map((ref) =>
          ref === FOOTNOTE_LABEL_ID ? prefix + FOOTNOTE_LABEL_ID : ref
        );
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

type CellAlign = "left" | "center" | "right";
/** GFM column alignment, which react-markdown passes as a text-align style. */
const cellAlign = (style: unknown): CellAlign | undefined => {
  const align = (style as { textAlign?: string } | undefined)?.textAlign;
  return align === "left" || align === "center" || align === "right"
    ? align
    : undefined;
};

/**
 * A link, opening an external one in a new tab and saying so (#1138). Its
 * other attributes pass through: a footnote ref or back-link carries its
 * id, `data-footnote-*`, `aria-describedby` and `aria-label`.
 */
const MarkdownLink: React.FC<
  React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }
> = ({ href, children, ...rest }) =>
  isExternalHref(href) ? (
    <Link {...rest} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </Link>
  ) : (
    <Link {...rest} href={href}>
      {children}
    </Link>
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
    a: ({ node: _node, href, children, ...rest }) =>
      href ? (
        <MarkdownLink {...rest} href={href}>
          {children}
        </MarkdownLink>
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
    // A table scrolls inside a focusable region named by its headers (up
    // to three, so tables in one answer don't share a name), and a wide one
    // never widens the page (WCAG 1.4.10, 2.1.1).
    table: ({ node, children }) => {
      const headerRow = findTag(
        findTag(node as unknown as TreeNode, "thead"),
        "tr"
      );
      const headers = (headerRow?.children ?? [])
        .filter((cell) => cell.tagName === "th")
        .map((cell) => treeText(cell).trim())
        .filter(Boolean)
        .slice(0, 3);
      return (
        <TableContainer
          role="region"
          tabIndex={0}
          aria-label={headers.length ? `Table: ${headers.join(", ")}` : "Table"}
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
    // A task item's checkbox is named by the item's text: the label wraps
    // both (axe: form fields have labels). GFM marks the item.
    li: ({ node: _node, className, children, ...rest }) => (
      <li className={className} {...rest}>
        {className?.split(" ").includes("task-list-item") ? (
          <label>{children}</label>
        ) : (
          children
        )}
      </li>
    ),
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
  // #1138: each instance's footnote ids are its own. Two answers on one
  // page both have a `fn-1`, and shared ids send a reference (and its
  // back-link) to the other answer's note.
  const instanceId = useId();
  const { remarkRehypeOptions, rehypePlugins } = useMemo(() => {
    const prefix = `md${instanceId.replace(/[^a-zA-Z0-9]/g, "")}-`;
    return {
      remarkRehypeOptions: {
        clobberPrefix: prefix,
        // Announced through the refs' aria-describedby, not shown as a
        // heading: a visible "Footnotes" heading would sit in the page's
        // outline under the answer's own headings.
        footnoteLabelTagName: "p",
        footnoteLabelProperties: { className: ["sr-only"] },
      },
      rehypePlugins: [prefixFootnoteLabel(prefix)],
    };
  }, [instanceId]);
  return (
    <Box data-markdown="" data-density={density} data-tone={tone}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        remarkRehypeOptions={remarkRehypeOptions}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </Box>
  );
};

export default Markdown;
