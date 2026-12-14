import { CHART_SANDBOX_CSP } from "../../../../../scripts/csp-policy.mjs";
import { SANDBOX_CSP, buildSandboxSrcdoc } from "../sandbox-srcdoc.util";

const FIXTURE = {
  d3Source: "window.d3 = { fixture: true };",
  bootstrapSource: "/* bootstrap fixture */",
};

describe("SANDBOX_CSP", () => {
  it("pins the no-egress policy exactly (spec Key decision 1)", () => {
    // 'unsafe-eval' is required: the bootstrap compiles the agent program
    // via new Function(). Egress stays closed — eval permission does not
    // open any network channel; containment is the opaque origin +
    // default-src 'none'.
    expect(SANDBOX_CSP).toBe(
      "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'"
    );
  });
});

describe("buildSandboxSrcdoc", () => {
  it("emits a doctype'd document with the CSP meta and both sources in order", () => {
    const doc = buildSandboxSrcdoc(FIXTURE);
    expect(doc).toMatch(/^<!doctype html>/i);
    expect(doc).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`
    );
    expect(doc).toContain('<div id="root">');
    const d3At = doc.indexOf(FIXTURE.d3Source);
    const bootstrapAt = doc.indexOf(FIXTURE.bootstrapSource);
    expect(d3At).toBeGreaterThan(-1);
    expect(bootstrapAt).toBeGreaterThan(d3At);
  });

  // #278: the widget must never clip its own marks, and must never present
  // its own scrollbars — horizontal scrolling belongs to the host wrapper,
  // vertical scrolling exists nowhere.
  it("lets SVG content paint outside its viewport and hides frame scrollbars", () => {
    const doc = buildSandboxSrcdoc(FIXTURE);
    expect(doc).toContain("#root svg{overflow:visible}");
    expect(doc).toMatch(/html,body\{[^}]*overflow:hidden/);
  });

  it("sizes #root as a border box so a shift for negative content fits", () => {
    // The bootstrap pads #root to bring negative-coordinate content into
    // view; with content-box sizing, `width:100%` + padding would overflow.
    expect(buildSandboxSrcdoc(FIXTURE)).toMatch(
      /#root\{[^}]*box-sizing:border-box/
    );
  });

  it("references no external URL (no http:// or https:// anywhere)", () => {
    const doc = buildSandboxSrcdoc(FIXTURE);
    expect(doc).not.toContain("http://");
    expect(doc).not.toContain("https://");
  });

  it("escapes </script> sequences inside embedded sources", () => {
    const doc = buildSandboxSrcdoc({
      ...FIXTURE,
      d3Source: 'var s = "</script>";',
    });
    // Only the document's own two closing tags survive; the embedded one
    // is escaped so it can't terminate the inline script early.
    expect(doc.split("</script>")).toHaveLength(3);
    expect(doc).toContain("<\\/script>");
  });
});

describe("the served sandbox document (#1285)", () => {
  it("carries the same policy every surface sends as its header", () => {
    expect(SANDBOX_CSP).toBe(CHART_SANDBOX_CSP);
    expect(buildSandboxSrcdoc(FIXTURE)).toContain(SANDBOX_CSP);
  });

  it("declares its language", () => {
    expect(buildSandboxSrcdoc(FIXTURE)).toContain('<html lang="en">');
  });
});
