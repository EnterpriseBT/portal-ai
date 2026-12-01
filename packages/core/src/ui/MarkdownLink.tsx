import React from "react";
import Link from "@mui/material/Link";

import { VisuallyHidden } from "./VisuallyHidden.js";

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

export type MarkdownLinkProps =
  React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
  };

/**
 * A markdown link (#1138), opening an external one in a new tab and saying
 * so. Its other attributes pass through: a footnote ref or back-link
 * carries its id, `data-footnote-*`, `aria-describedby` and `aria-label`.
 * Pure UI, rendered by `Markdown`'s element map.
 */
export const MarkdownLink: React.FC<MarkdownLinkProps> = ({
  href,
  children,
  ...rest
}) =>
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

export default MarkdownLink;
