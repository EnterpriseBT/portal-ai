import { describe, it, expect } from "@jest/globals";
import {
  OrganizationAiModelsPatchRequestBodySchema,
  OrganizationAiModelsGetResponsePayloadSchema,
} from "../../contracts/organization-ai-models.contract.js";

const sel = { modelId: "claude-haiku-4-5-20251001", account: "platform" };

describe("OrganizationAiModelsPatchRequestBodySchema (#1179)", () => {
  it("accepts one role, several roles, and null (reset) (case 1)", () => {
    for (const selections of [
      { agent: sel },
      { agent: sel, chart_codegen: sel },
      { view_filter_suggester: null },
    ]) {
      expect(
        OrganizationAiModelsPatchRequestBodySchema.safeParse({ selections })
          .success
      ).toBe(true);
    }
  });

  it("refuses an empty selections map (case 2)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({ selections: {} })
        .success
    ).toBe(false);
  });

  it("refuses an unknown role key (case 3)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { summarizer: sel },
      }).success
    ).toBe(false);
  });

  it("refuses an unknown top-level key (case 4)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { agent: sel },
        extra: true,
      }).success
    ).toBe(false);
  });

  it("refuses an account other than platform (case 5)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { agent: { ...sel, account: "org" } },
      }).success
    ).toBe(false);
  });

  it("refuses an empty model id (case 6)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { agent: { ...sel, modelId: "" } },
      }).success
    ).toBe(false);
  });
});

describe("OrganizationAiModelsGetResponsePayloadSchema (#1179)", () => {
  const choice = (modelId: string, displayName: string) => ({
    modelId,
    displayName,
    retiresOn: null,
  });
  const role = {
    role: "agent",
    name: "Portal agent",
    description: "Answers questions and runs tools in portal sessions.",
    default: choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
    choices: [
      choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
      choice("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
    ],
  };

  it("parses a role with no fallback, and one that fell back (case 7)", () => {
    const ok = OrganizationAiModelsGetResponsePayloadSchema.safeParse({
      roles: [
        {
          ...role,
          selected: sel,
          effective: {
            ...choice("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
            account: "platform",
          },
          fallback: null,
        },
        {
          ...role,
          role: "chart_codegen",
          selected: { modelId: "claude-opus-4-8", account: "platform" },
          effective: {
            ...choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
            account: "platform",
          },
          fallback: { reason: "not_in_plan" },
        },
      ],
    });
    expect(ok.success).toBe(true);
  });
});
