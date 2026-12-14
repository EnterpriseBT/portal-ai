import { describe, it, expect } from "@jest/globals";

import {
  CSP_REPORT_MAX_ENTRIES,
  summarizeCspReports,
} from "../../utils/csp-report.util.js";

/**
 * The browser's Content-Security-Policy violation reports (#1285), reduced to
 * what one log line needs. Two wire shapes exist: the legacy `report-uri`
 * body and the Reporting API's array.
 */
describe("summarizeCspReports", () => {
  it("reads a legacy report-uri body", () => {
    expect(
      summarizeCspReports({
        "csp-report": {
          "document-uri": "https://app.portalsai.io/portals/abc?tab=1#x",
          "blocked-uri": "https://evil.example/pixel.png?token=secret",
          "effective-directive": "img-src",
          "violated-directive": "img-src 'self'",
          disposition: "enforce",
          "source-file": "https://app.portalsai.io/assets/index-1.js",
          "line-number": 12,
        },
      })
    ).toEqual([
      {
        documentUri: "https://app.portalsai.io/portals/abc",
        blockedUri: "https://evil.example/pixel.png",
        effectiveDirective: "img-src",
        disposition: "enforce",
        sourceFile: "https://app.portalsai.io/assets/index-1.js",
        lineNumber: 12,
      },
    ]);
  });

  it("falls back to violated-directive's name when effective-directive is absent", () => {
    const [entry] = summarizeCspReports({
      "csp-report": { "violated-directive": "script-src 'self'" },
    })!;
    expect(entry.effectiveDirective).toBe("script-src");
  });

  it("reads a Reporting API array and skips other report types", () => {
    expect(
      summarizeCspReports([
        {
          type: "csp-violation",
          body: {
            documentURL: "https://app.portalsai.io/",
            blockedURL: "inline",
            effectiveDirective: "script-src-elem",
            disposition: "report",
            lineNumber: 3,
          },
        },
        { type: "deprecation", body: { id: "x" } },
      ])
    ).toEqual([
      {
        documentUri: "https://app.portalsai.io/",
        blockedUri: "inline",
        effectiveDirective: "script-src-elem",
        disposition: "report",
        sourceFile: null,
        lineNumber: 3,
      },
    ]);
  });

  it(`keeps at most ${CSP_REPORT_MAX_ENTRIES} entries`, () => {
    const many = Array.from({ length: 50 }, () => ({
      type: "csp-violation",
      body: { blockedURL: "eval" },
    }));
    expect(summarizeCspReports(many)).toHaveLength(CSP_REPORT_MAX_ENTRIES);
  });

  it("truncates long strings and ignores non-string fields", () => {
    const [entry] = summarizeCspReports({
      "csp-report": {
        "blocked-uri": `data:${"a".repeat(2000)}`,
        "effective-directive": { not: "a string" },
        "line-number": "12",
      },
    })!;
    expect(entry.blockedUri).toHaveLength(512);
    expect(entry.effectiveDirective).toBeNull();
    expect(entry.lineNumber).toBeNull();
  });

  it("refuses a body that is neither shape", () => {
    expect(summarizeCspReports({})).toBeNull();
    expect(summarizeCspReports({ "csp-report": "x" })).toBeNull();
    expect(summarizeCspReports("text")).toBeNull();
    expect(summarizeCspReports(null)).toBeNull();
    expect(summarizeCspReports([1, 2])).toEqual([]);
  });
});
