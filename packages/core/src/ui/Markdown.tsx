import React, { useId, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";

import {
  MarkdownCodeBlock,
  hasMarkdownCodeRenderer,
  registerMarkdownCodeRenderer,
  type MarkdownCodeProps,
  type MarkdownCodeRenderer,
} from "./MarkdownCodeBlock.js";
import { MarkdownLink, isExternalHref } from "./MarkdownLink.js";

// The public surface lives in Markdown's module (the barrel exports this
// file only), so its pieces' files stay internal.
export {
  hasMarkdownCodeRenderer,
  isExternalHref,
  registerMarkdownCodeRenderer,
  type MarkdownCodeProps,
  type MarkdownCodeRenderer,
};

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

const HEADING_DEPTHS = [1, 2, 3, 4, 5, 6] as const;

// ── Syntax-tree helpers (#1138) ─────────────────────────────────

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

/** The parts of a hast element the link step reads and marks. */
interface LinkNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: LinkNode[];
}

/**
 * A rehype step that marks an image inside a link (`[![alt](img)](url)`).
 * An image renders as a link to itself, and inside a link that would nest
 * one link in another (invalid, and a click followed the image URL), so a
 * marked image renders as its name inside the outer link instead.
 */
const markImagesInLinks = () => (tree: LinkNode) => {
  const visit = (node: LinkNode, inLink: boolean) => {
    if (inLink && node.tagName === "img") {
      node.properties = { ...node.properties, dataInLink: "true" };
    }
    const nowInLink = inLink || node.tagName === "a";
    node.children?.forEach((child) => visit(child, nowInLink));
  };
  visit(tree, false);
};

/** Whether a hast element's first element child is a task checkbox. */
const startsWithCheckbox = (node: unknown): boolean => {
  const first = (node as LinkNode | undefined)?.children?.find(
    (child) => child.type === "element"
  );
  return first?.tagName === "input";
};

/** A React child that's a nested list, which a label mustn't hold. */
const isList = (child: React.ReactNode): boolean =>
  React.isValidElement(child) && (child.type === "ul" || child.type === "ol");

type CellAlign = "left" | "center" | "right";
/** GFM column alignment, which react-markdown passes as a text-align style. */
const cellAlign = (style: unknown): CellAlign | undefined => {
  const align = (style as { textAlign?: string } | undefined)?.textAlign;
  return align === "left" || align === "center" || align === "right"
    ? align
    : undefined;
};

/**
 * The element map for a given heading base. Built once per base. Its
 * entries are react-markdown's per-element render functions, not named
 * components: anything worth naming (MarkdownLink, MarkdownCodeBlock) has
 * its own file (CLAUDE.md Component File Policy).
 */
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
    // A loose task item's checkbox sits inside its paragraph, so the
    // label goes inside the paragraph too (a label holds phrasing content).
    p: ({ node, children, ...props }) => (
      <Typography
        variant={density === "compact" ? "body2" : "body1"}
        component="p"
        {...props}
      >
        {startsWithCheckbox(node) ? <label>{children}</label> : children}
      </Typography>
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
    img: (props) => {
      const { src, alt } = props;
      const url = typeof src === "string" ? src : "";
      if (!url) return <>{alt ?? ""}</>;
      // Inside a link it's that link's text: no link within a link.
      if ((props as Record<string, unknown>)["data-in-link"]) {
        return <>{`Image: ${alt || url}`}</>;
      }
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
      <MarkdownCodeBlock {...codeBlockProps(node as unknown as TreeNode)} />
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
    // A task item's checkbox is named by the item's own text: a label
    // wraps the checkbox and that text (axe: form fields have labels). A
    // label holds phrasing content only, so a nested list stays outside it,
    // and a loose item's paragraph labels its own checkbox (above).
    li: ({ node, className, children, ...rest }) => {
      const isTask = className?.split(" ").includes("task-list-item");
      if (!isTask || !startsWithCheckbox(node)) {
        return (
          <li className={className} {...rest}>
            {children}
          </li>
        );
      }
      const items = React.Children.toArray(children);
      const split = items.findIndex(isList);
      const own = split === -1 ? items : items.slice(0, split);
      const nested = split === -1 ? [] : items.slice(split);
      return (
        <li className={className} {...rest}>
          <label>{own}</label>
          {nested}
        </li>
      );
    },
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
      rehypePlugins: [prefixFootnoteLabel(prefix), markImagesInLinks],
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
