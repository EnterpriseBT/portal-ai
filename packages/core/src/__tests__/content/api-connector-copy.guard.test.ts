import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "@jest/globals";

/**
 * #1164: the connector is called "API" wherever users read about it, since
 * it speaks REST and GraphQL. Help content (also rendered on the marketing
 * site) must not say "REST API"; naming the kinds ("REST or GraphQL") is
 * fine. Identifiers (the rest-api slug, REST_API_* codes) aren't copy.
 */
const CONTENT_DIR = new URL("../../content/", import.meta.url);

describe("API connector copy (#1164)", () => {
  it('no Help content says "REST API"', () => {
    const files = readdirSync(CONTENT_DIR).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) =>
      readFileSync(join(CONTENT_DIR.pathname, file), "utf8")
        .split("\n")
        .map((line, i) => ({ file, line: i + 1, text: line }))
        .filter(({ text }) => /REST APIs?\b/.test(text))
    );
    expect(hits).toEqual([]);
  });
});
