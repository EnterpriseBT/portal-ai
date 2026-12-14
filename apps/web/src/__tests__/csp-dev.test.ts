import { createHash } from "node:crypto";

import {
  inlineScriptHashes,
  isDocumentRequest,
} from "../../scripts/csp-dev.mjs";

/**
 * The Vite dev server's half of the Content-Security-Policy (#1285). Dev
 * enforces the same policy as every deployed surface, plus a hash for each
 * inline script Vite injects (the React-refresh preamble), so a violation
 * shows while developing rather than after deploy.
 */

const sha256 = (text: string) =>
  `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;

describe("inlineScriptHashes", () => {
  it("hashes each inline script's exact text, in order", () => {
    const html = [
      "<html><head>",
      '<script type="module">import { injectIntoGlobalHook } from "/@react-refresh";\nwindow.$RefreshReg$ = () => {};</script>',
      '<script type="module" src="/@vite/client"></script>',
      "</head><body><script>\n  window.x = 1;\n</script>",
      '<script src="/config.js"></script>',
      "</body></html>",
    ].join("\n");

    expect(inlineScriptHashes(html)).toEqual([
      sha256(
        'import { injectIntoGlobalHook } from "/@react-refresh";\nwindow.$RefreshReg$ = () => {};'
      ),
      sha256("\n  window.x = 1;\n"),
    ]);
  });

  it("skips scripts with a src and empty inline scripts", () => {
    expect(
      inlineScriptHashes(
        '<script src="/a.js"></script><script></script><SCRIPT SRC="/b.js"></SCRIPT>'
      )
    ).toEqual([]);
  });

  it("de-duplicates identical scripts", () => {
    expect(
      inlineScriptHashes("<script>a()</script><script>a()</script>")
    ).toEqual([sha256("a()")]);
  });
});

describe("isDocumentRequest", () => {
  const html = "text/html,application/xhtml+xml,*/*;q=0.8";

  it.each(["/", "/portals/abc", "/settings?tab=billing", "/index.html"])(
    "is true for the app document at %s",
    (url) => {
      expect(isDocumentRequest({ method: "GET", url, accept: html })).toBe(
        true
      );
    }
  );

  it.each([
    "/assets/chart-sandbox-dev.html",
    "/assets/index.js",
    "/@vite/client",
    "/@react-refresh",
    "/@fs/workspace/x.ts",
    "/@id/virtual:chart-sandbox-url",
    "/src/main.tsx",
    "/node_modules/.vite/deps/react.js",
    "/api/profile",
    "/config.js",
    "/version.json",
    "/favicon.svg",
  ])("is false for %s", (url) => {
    expect(isDocumentRequest({ method: "GET", url, accept: html })).toBe(false);
  });

  it("is false for a fetch that doesn't accept HTML, and for non-GET", () => {
    expect(
      isDocumentRequest({ method: "GET", url: "/", accept: "application/json" })
    ).toBe(false);
    expect(isDocumentRequest({ method: "POST", url: "/", accept: html })).toBe(
      false
    );
  });
});
