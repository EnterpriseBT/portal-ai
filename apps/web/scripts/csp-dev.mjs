// The Vite dev server's half of the Content-Security-Policy (#1285): the
// pure parts of vite.config.ts's cspDevHeaders() plugin. Dev enforces the
// same policy as every deployed surface (csp-policy.mjs), plus a sha256 for
// each inline script Vite injects into index.html (the React-refresh
// preamble), never 'unsafe-inline'.

import { createHash } from "node:crypto";

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

/** `sha256-<base64>` for each distinct non-empty inline script, in order. */
export function inlineScriptHashes(html) {
  const hashes = [];
  for (const [, attributes, body] of html.matchAll(SCRIPT)) {
    if (/\bsrc\s*=/i.test(attributes) || body.trim() === "") continue;
    const hash = `sha256-${createHash("sha256").update(body, "utf8").digest("base64")}`;
    if (!hashes.includes(hash)) hashes.push(hash);
  }
  return hashes;
}

/** Dev-server paths that are never the app document. */
const NOT_DOCUMENTS =
  /^\/(assets|@vite|@react-refresh|@fs|@id|src|node_modules|api)(\/|$)/;

/**
 * Whether a dev-server request is for the app's HTML document (index.html,
 * or a client route the SPA fallback answers with it). The policy goes on
 * those responses only; the chart sandbox, under /assets, gets its own.
 */
export function isDocumentRequest({ method, url, accept }) {
  if (method !== "GET" || !String(accept ?? "").includes("text/html")) {
    return false;
  }
  const path = String(url ?? "/").split(/[?#]/)[0];
  if (NOT_DOCUMENTS.test(path)) return false;
  const last = path.split("/").pop() ?? "";
  return !last.includes(".") || last === "index.html";
}
