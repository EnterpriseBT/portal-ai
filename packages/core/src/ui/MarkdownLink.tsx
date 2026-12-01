import React from "react";
import Link from "@mui/material/Link";

import { VisuallyHidden } from "./VisuallyHidden.js";

/** Stands in for the page when there's no window (no origin to resolve against). */
const NO_ORIGIN = "http://no-origin.invalid";

/**
 * #1138: whether a link leaves the app: an http(s) URL on another origin
 * once resolved against the page, as the browser will. So `//host`,
 * `/\host` and `HTTPS://HOST` count, not only a literal "https://"
 * (adversarial walk). Relative URLs, fragments (`#fn-1`) and non-web
 * schemes (`mailto:`) stay in the same tab.
 */
export function isExternalHref(
  href: string,
  origin: string = typeof window === "undefined" ? "" : window.location.origin
): boolean {
  const base = origin || NO_ORIGIN;
  try {
    const url = new URL(href, base);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin !== new URL(base).origin
    );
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
