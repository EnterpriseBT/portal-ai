import React, { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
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
    // Inline code; a fenced block's code (inside <pre>) is handled with
    // its <pre> (the code-block slice).
    code: ({ node: _node, className, children }) => (
      <Typography component="code" variant="monospace" className={className}>
        {children}
      </Typography>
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
  return (
    <Box data-markdown="" data-density={density} data-tone={tone}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </Box>
  );
};

export default Markdown;
