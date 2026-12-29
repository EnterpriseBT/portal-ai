/**
 * #1469: `isWellFormedLikePattern` decides which LIKE and ILIKE conditions
 * count as row-safe, so a view's barrier can be lifted for them. Here
 * Postgres judges every short pattern against many texts: a pattern the rule
 * accepts never fails on any text, and a pattern it refuses does fail on one.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import postgres from "postgres";

import { isWellFormedLikePattern } from "../../../services/portal-sql-parse.util.js";

/** Plain letters in both cases, both wildcards, the escape and a multibyte
 *  letter. */
const ALPHABET = ["a", "A", "%", "_", "\\", "é"];

function strings(maxLength: number): string[] {
  const out: string[] = [];
  let level = [""];
  for (let n = 1; n <= maxLength; n += 1) {
    level = level.flatMap((prefix) => ALPHABET.map((c) => prefix + c));
    out.push(...level);
  }
  return out;
}

/** A text the pattern's prefix matches literally, then `x`: the matcher
 *  reaches the pattern's last character on it. */
function textReachingEnd(pattern: string): string {
  const prefix = pattern.slice(0, -1);
  let text = "";
  for (let i = 0; i < prefix.length; i += 1) {
    const c = prefix[i]!;
    if (c === "\\") {
      text += prefix[i + 1] ?? "";
      i += 1;
    } else if (c === "_") {
      text += "a";
    } else if (c !== "%") {
      text += c;
    }
  }
  return `${text}x`;
}

describe("a well-formed LIKE pattern never fails on a value (#1469)", () => {
  let connection!: ReturnType<typeof postgres>;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    // One connection, so the session's helper stays visible.
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    await connection.unsafe(`
      CREATE FUNCTION pg_temp.like_fails(t text, p text, ci boolean)
      RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        IF ci THEN PERFORM t ILIKE p; ELSE PERFORM t LIKE p; END IF;
        RETURN false;
      EXCEPTION WHEN others THEN
        RETURN true;
      END $$`);
  });

  afterAll(async () => {
    await connection.end({ timeout: 5 });
  });

  const patterns = strings(4);

  it("accepts only patterns that no text makes fail", async () => {
    const accepted = patterns.filter(isWellFormedLikePattern);
    const texts = ["", "aé%_\\Ax", ...strings(3)];
    const failing = await connection.unsafe(
      `SELECT DISTINCT p, ci
         FROM unnest($1::text[]) p, unnest($2::text[]) t,
              (VALUES (false), (true)) c(ci)
        WHERE pg_temp.like_fails(t, p, ci)`,
      [accepted, texts]
    );
    expect(accepted.length).toBeGreaterThan(1000);
    expect(failing).toEqual([]);
  });

  it("refuses only patterns that some text makes fail", async () => {
    const refused = patterns.filter((p) => !isWellFormedLikePattern(p));
    const rows = await connection.unsafe(
      `SELECT p, ci, pg_temp.like_fails(t, p, ci) AS fails
         FROM unnest($1::text[], $2::text[]) x(p, t),
              (VALUES (false), (true)) c(ci)`,
      [refused, refused.map(textReachingEnd)]
    );
    expect(refused.length).toBeGreaterThan(100);
    expect(rows.filter((r) => !r.fails)).toEqual([]);
  });
});
