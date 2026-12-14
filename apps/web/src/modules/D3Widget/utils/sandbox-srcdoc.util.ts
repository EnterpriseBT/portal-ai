/**
 * The sandbox iframe's Content-Security-Policy (#268, spec Key decision 1).
 * `default-src 'none'` closes every network channel (fetch/XHR/WebSocket,
 * img/font/media beacons, remote import()); only the two inline scripts
 * (D3 + bootstrap) and inline styles may run. `'unsafe-eval'` is required
 * because the bootstrap compiles the agent program via `new Function()` —
 * it grants no network channel; containment is the opaque origin
 * (`sandbox="allow-scripts"` — no cookies, storage, or app-origin reach)
 * plus the closed `default-src`.
 */
export const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'";

/**
 * `</script>` inside an embedded source would terminate the inline
 * <script> element early. `<\/script>` is byte-identical inside JS string
 * literals and cannot appear outside them in valid JS, so the escape is
 * behavior-preserving.
 */
const escapeInlineScript = (source: string): string =>
  source.replace(/<\/script/gi, "<\\/script");

/**
 * Composes the chart sandbox document. Pure, with the sources injected:
 * vite.config.ts's chartSandbox() plugin calls it with d3's UMD bundle and
 * `sandbox-bootstrap.js`, and serves the result as its own document (#1285),
 * so its policy is its own rather than the app's (a srcdoc frame would
 * inherit the app's Content-Security-Policy and block these inline scripts).
 * Tests call it with fixtures.
 */
export function buildSandboxSrcdoc(parts: {
  d3Source: string;
  bootstrapSource: string;
}): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head>',
    `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`,
    // #278: `#root svg{overflow:visible}` lets marks a program draws outside
    // its declared viewport actually paint, once the bootstrap has grown #root
    // to the measured extent (nothing clips, because the document box contains
    // what was painted). `overflow:hidden` on html/body means the frame never
    // shows scrollbars of its own — horizontal scrolling belongs to the host's
    // wrapper, and vertical scrolling exists nowhere (the widget always fits
    // its visualization). `box-sizing:border-box` on #root lets the bootstrap
    // pad it — shifting negative-coordinate content into view — without
    // `width:100%` overflowing.
    "<style>html,body{margin:0;padding:0;overflow:hidden}#root{width:100%;box-sizing:border-box}#root svg{overflow:visible}</style>",
    "</head><body>",
    '<div id="root"></div>',
    `<script>${escapeInlineScript(parts.d3Source)}</script>`,
    `<script>${escapeInlineScript(parts.bootstrapSource)}</script>`,
    "</body></html>",
  ].join("");
}
