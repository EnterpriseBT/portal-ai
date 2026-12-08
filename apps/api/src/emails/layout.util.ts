/**
 * The shared HTML shell for Portals AI emails (#1184): one centred column in a
 * table (what mail clients render reliably), inline styles only, no remote
 * images or fonts, and a plain button link. Callers pass already-escaped HTML.
 */

export interface EmailLayout {
  /** Already-escaped heading text. */
  heading: string;
  /** Already-escaped paragraphs, rendered in order. */
  paragraphs: string[];
  /** The call to action: an already-escaped label and a URL. None for an
   *  email that asks nothing of its reader (the sign-up alert, #1230). */
  action?: { label: string; url: string };
  /** Already-escaped small print under the button. */
  footer: string[];
}

const BRAND = "#1f3a5f";
const TEXT = "#1d1d1f";
const MUTED = "#5f6368";

export function renderEmailLayout(layout: EmailLayout): string {
  const paragraphs = layout.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${TEXT};">${p}</p>`
    )
    .join("");
  const footer = layout.footer
    .map(
      (p) =>
        `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:${MUTED};">${p}</p>`
    )
    .join("");
  // The URL is ours (an origin we configured plus a hex token), but it is
  // still escaped as an attribute value.
  const href = layout.action?.url
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  const action =
    layout.action && href
      ? [
          `<p style="margin:24px 0;"><a href="${href}" style="display:inline-block;padding:12px 20px;background:${BRAND};color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:bold;">${layout.action.label}</a></p>`,
          `<p style="margin:0 0 24px;font-size:13px;line-height:20px;color:${MUTED};">If the button doesn't work, copy this link into your browser:<br><a href="${href}" style="color:${BRAND};word-break:break-all;">${href}</a></p>`,
        ].join("")
      : "";

  return [
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>${layout.heading}</title></head>`,
    `<body style="margin:0;padding:0;background:#f4f5f7;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">`,
    `<tr><td align="center" style="padding:32px 16px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;">`,
    `<tr><td style="padding:32px;font-family:Arial,Helvetica,sans-serif;">`,
    `<p style="margin:0 0 24px;font-size:14px;font-weight:bold;color:${BRAND};">Portals AI</p>`,
    `<h1 style="margin:0 0 16px;font-size:22px;line-height:30px;color:${TEXT};">${layout.heading}</h1>`,
    paragraphs,
    action,
    footer,
    `</td></tr></table></td></tr></table></body></html>`,
  ].join("");
}
