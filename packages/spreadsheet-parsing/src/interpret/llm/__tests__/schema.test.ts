import { describe, it, expect } from "@jest/globals";
import { z } from "zod";

import {
  AxisNameRecommenderResponseSchema,
  ClassifierResponseSchema,
} from "../schema.js";

describe("ClassifierResponseSchema", () => {
  it("accepts a well-formed classifications array", () => {
    const out = ClassifierResponseSchema.safeParse({
      classifications: [
        {
          sourceHeader: "email",
          columnDefinitionId: "col-email",
          confidence: 0.9,
          rationale: "exact semantic match",
        },
        {
          sourceHeader: "misc",
          columnDefinitionId: null,
          confidence: 0,
          rationale: null,
        },
      ],
    });
    expect(out.success).toBe(true);
  });

  // #1176: every property is required (portable across providers), so a
  // missing rationale is sent as null rather than omitted.
  it("requires rationale, accepting null", () => {
    const entry = {
      sourceHeader: "a",
      columnDefinitionId: null,
      confidence: 0,
    };
    expect(
      ClassifierResponseSchema.safeParse({ classifications: [entry] }).success
    ).toBe(false);
    expect(
      ClassifierResponseSchema.safeParse({
        classifications: [{ ...entry, rationale: null }],
      }).success
    ).toBe(true);
  });

  it("still rejects an empty sourceHeader or columnDefinitionId", () => {
    const ok = {
      sourceHeader: "a",
      columnDefinitionId: "col-a",
      confidence: 1,
      rationale: null,
    };
    for (const bad of [
      { ...ok, sourceHeader: "" },
      { ...ok, columnDefinitionId: "" },
    ]) {
      expect(
        ClassifierResponseSchema.safeParse({ classifications: [bad] }).success
      ).toBe(false);
    }
  });

  it("emits a portable JSON schema: nullable fields, no minLength, all required", () => {
    const item = (
      z.toJSONSchema(ClassifierResponseSchema) as unknown as {
        properties: { classifications: { items: Record<string, unknown> } };
      }
    ).properties.classifications.items;
    expect(item.required).toEqual([
      "sourceHeader",
      "columnDefinitionId",
      "confidence",
      "rationale",
    ]);
    expect(JSON.stringify(item)).not.toMatch(/minLength|oneOf|allOf/);
  });

  it("accepts confidence outside [0, 1] (clamping happens on receipt)", () => {
    const out = ClassifierResponseSchema.safeParse({
      classifications: [
        {
          sourceHeader: "x",
          columnDefinitionId: "id",
          confidence: 1.1,
          rationale: null,
        },
      ],
    });
    expect(out.success).toBe(true);
  });

  it("rejects non-null-non-string columnDefinitionId", () => {
    const out = ClassifierResponseSchema.safeParse({
      classifications: [
        { sourceHeader: "x", columnDefinitionId: 42, confidence: 0.5 },
      ],
    });
    expect(out.success).toBe(false);
  });

  it("rejects missing classifications key", () => {
    const out = ClassifierResponseSchema.safeParse({});
    expect(out.success).toBe(false);
  });
});

describe("AxisNameRecommenderResponseSchema", () => {
  it("accepts { name, confidence }", () => {
    expect(
      AxisNameRecommenderResponseSchema.safeParse({
        name: "Month",
        confidence: 0.8,
      }).success
    ).toBe(true);
  });

  it("rejects empty name", () => {
    expect(
      AxisNameRecommenderResponseSchema.safeParse({
        name: "",
        confidence: 0.5,
      }).success
    ).toBe(false);
  });

  it("accepts confidence > 1 (clamping happens on receipt)", () => {
    expect(
      AxisNameRecommenderResponseSchema.safeParse({
        name: "Month",
        confidence: 1.5,
      }).success
    ).toBe(true);
  });

  it("rejects missing confidence", () => {
    expect(
      AxisNameRecommenderResponseSchema.safeParse({ name: "Month" }).success
    ).toBe(false);
  });
});
