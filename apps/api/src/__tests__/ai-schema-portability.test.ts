/**
 * Portable response schemas (#1176): every schema a role hands to
 * `generateObject` must be one every provider's structured output accepts.
 * Spec: docs/PROVIDER_ADAPTERS.spec.md → "Response schemas (portable)".
 */

import { describe, it, expect } from "@jest/globals";
import { z } from "zod";

import { LlmBridge } from "@portalai/core/contracts";

import { ClassificationResponseSchema } from "../adapters/rest-api/classifier.ai.js";
import { SuggesterResponseSchema as JsonataSuggesterResponseSchema } from "../adapters/rest-api/jsonata-suggest.ai.js";
import { SuggesterResponseSchema as FilterSuggesterResponseSchema } from "../services/curated-view-filter-suggest.ai.js";

const SCHEMAS: [string, z.ZodType][] = [
  ["spreadsheet classifier", LlmBridge.ClassifierResponseSchema],
  ["spreadsheet axis name", LlmBridge.AxisNameRecommenderResponseSchema],
  ["API field classifier", ClassificationResponseSchema],
  ["API transform suggester", JsonataSuggesterResponseSchema],
  ["view filter suggester", FilterSuggesterResponseSchema],
];

const BOUNDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "pattern",
];

/** Every rule a node breaks, with its JSON path. */
function violations(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((n, i) => violations(n, `${path}[${i}]`));
  }
  if (node === null || typeof node !== "object") return [];
  const obj = node as Record<string, unknown>;
  const out: string[] = [];
  for (const key of BOUNDS) if (key in obj) out.push(`${path}: ${key}`);
  if ("oneOf" in obj) out.push(`${path}: oneOf`);
  if ("allOf" in obj) out.push(`${path}: allOf`);
  if ("anyOf" in obj) {
    const members = obj.anyOf as { type?: string }[];
    const nullable =
      members.length === 2 && members.some((m) => m.type === "null");
    if (!nullable) out.push(`${path}: anyOf other than {T, null}`);
  }
  if (Array.isArray(obj.type)) {
    const types = obj.type as string[];
    if (!(types.length === 2 && types.includes("null"))) {
      out.push(`${path}: type union other than [T, null]`);
    }
  }
  if ("additionalProperties" in obj && obj.additionalProperties !== false) {
    out.push(`${path}: additionalProperties`);
  }
  if (obj.type === "object" && obj.properties) {
    const required = new Set((obj.required as string[] | undefined) ?? []);
    for (const key of Object.keys(obj.properties as object)) {
      if (!required.has(key)) out.push(`${path}.${key}: not required`);
    }
  }
  for (const [key, value] of Object.entries(obj)) {
    out.push(...violations(value, `${path}.${key}`));
  }
  return out;
}

describe("AI response schema portability (#1176)", () => {
  it.each(SCHEMAS)("%s is portable", (_, schema) => {
    expect(violations(z.toJSONSchema(schema))).toEqual([]);
  });

  it("the checker catches each rule", () => {
    const bad = z.object({
      a: z.string().min(1),
      b: z.string().optional(),
      c: z.union([z.string(), z.number()]),
      d: z.number().max(1),
      e: z.union([z.object({ x: z.string() }), z.object({ y: z.string() })]),
    });
    expect(violations(z.toJSONSchema(bad))).toEqual(
      expect.arrayContaining([
        expect.stringContaining("minLength"),
        "$.b: not required",
        expect.stringContaining("type union other than"),
        expect.stringContaining("maximum"),
        expect.stringContaining("anyOf other than"),
      ])
    );
  });

  it("still rejects an empty string where one is required", () => {
    expect(
      JsonataSuggesterResponseSchema.safeParse({ expression: "" }).success
    ).toBe(false);
    expect(
      FilterSuggesterResponseSchema.safeParse({ filterSql: "" }).success
    ).toBe(false);
    expect(
      LlmBridge.AxisNameRecommenderResponseSchema.safeParse({
        name: "",
        confidence: 1,
      }).success
    ).toBe(false);
  });
});
