/**
 * The legal pages' "Last updated" dates (#1407): the app's one date format,
 * from the ISO date each page keeps, never a hand-written label that can
 * drift from it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, it, expect } from "@jest/globals";

import { legalDate } from "../legal-date.js";

const PAGES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../pages"
);

describe("legalDate (#1407)", () => {
  it("labels a date in the app's format, keeping the ISO date for <time>", () => {
    expect(legalDate("2026-12-12")).toEqual({
      iso: "2026-12-12",
      label: "12 Dec 2026",
    });
    expect(legalDate("2026-10-02").label).toBe("02 Oct 2026");
  });

  it("refuses a date that isn't one, so a typo fails the build", () => {
    expect(() => legalDate("2026-02-30")).toThrow(/2026-02-30/);
  });

  it.each(["privacy.astro", "terms.astro", "security.astro"])(
    "%s labels its date through legalDate",
    (page) => {
      const source = fs.readFileSync(path.join(PAGES, page), "utf8");
      expect(source).toContain("legalDate(");
      expect(source).toContain("<time datetime={effective.iso}");
      expect(source).not.toContain("EFFECTIVE_DATE_LABEL");
    }
  );
});
