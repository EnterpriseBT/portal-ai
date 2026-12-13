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

  it("refuses an unknown account (case 5)", () => {
    expect(
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { agent: { ...sel, account: "partner" } },
      }).success
    ).toBe(false);
  });

  it("needs credentialId on the org's account and refuses it on the platform's (#1181)", () => {
    const parse = (selection: object) =>
      OrganizationAiModelsPatchRequestBodySchema.safeParse({
        selections: { agent: selection },
      }).success;
    expect(parse({ ...sel, account: "org", credentialId: "cred-1" })).toBe(
      true
    );
    expect(parse({ ...sel, account: "org" })).toBe(false);
    expect(parse({ ...sel, credentialId: "cred-1" })).toBe(false);
    expect(parse({ ...sel, account: "org", credentialId: "" })).toBe(false);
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
    provider: "anthropic",
  });
  const role = {
    role: "agent",
    name: "Portal agent",
    description: "Answers questions and runs tools in portal sessions.",
    sends: "Your messages and the results of the tools it runs.",
    default: choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
    choices: [
      choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
      choice("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
    ],
    excluded: [choice("claude-opus-4-8", "Claude Opus 4.8")],
    orgChoices: [],
  };
  const platform = {
    account: "platform",
    credentialId: null,
    accountName: null,
  };

  it("parses a role with no fallback, and one that fell back (case 7)", () => {
    const ok = OrganizationAiModelsGetResponsePayloadSchema.safeParse({
      roles: [
        {
          ...role,
          selected: { ...sel, ...platform, displayName: "Claude Haiku 4.5" },
          effective: {
            ...choice("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
            ...platform,
          },
          fallback: null,
        },
        {
          ...role,
          role: "chart_codegen",
          selected: {
            modelId: "claude-opus-4-8",
            ...platform,
            displayName: null,
          },
          effective: {
            ...choice("claude-sonnet-4-6", "Claude Sonnet 4.6"),
            ...platform,
          },
          fallback: { reason: "not_in_plan" },
        },
      ],
    });
    expect(ok.success).toBe(true);
  });

  it("carries sends, excluded, each choice's provider and the saved model's name (#1180)", () => {
    const parsed = OrganizationAiModelsGetResponsePayloadSchema.parse({
      roles: [
        {
          ...role,
          selected: { ...sel, ...platform, displayName: "Claude Haiku 4.5" },
          effective: {
            ...choice("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
            ...platform,
          },
          fallback: null,
        },
      ],
    });
    expect(parsed.roles[0].sends).toBe(role.sends);
    expect(parsed.roles[0].excluded[0].provider).toBe("anthropic");
    expect(parsed.roles[0].selected?.displayName).toBe("Claude Haiku 4.5");
  });

  it("refuses a choice from an unknown provider (#1180)", () => {
    const bad = OrganizationAiModelsGetResponsePayloadSchema.safeParse({
      roles: [
        {
          ...role,
          choices: [{ ...choice("x", "X"), provider: "gemini" }],
          selected: null,
          effective: { ...choice("x", "X"), ...platform },
          fallback: null,
        },
      ],
    });
    expect(bad.success).toBe(false);
  });

  it("carries an org account's credential and name, orgChoices, and credential_unavailable (#1181)", () => {
    const org = {
      account: "org",
      credentialId: "cred-1",
      accountName: "Acme prod",
    };
    const parsed = OrganizationAiModelsGetResponsePayloadSchema.parse({
      roles: [
        {
          ...role,
          orgChoices: [choice("claude-opus-4-8", "Claude Opus 4.8")],
          selected: {
            modelId: "claude-opus-4-8",
            ...org,
            displayName: "Claude Opus 4.8",
          },
          effective: {
            ...choice("claude-opus-4-8", "Claude Opus 4.8"),
            ...org,
          },
          fallback: { reason: "credential_unavailable" },
        },
      ],
    });
    expect(parsed.roles[0].effective.accountName).toBe("Acme prod");
    expect(parsed.roles[0].orgChoices).toHaveLength(1);
    expect(parsed.roles[0].fallback?.reason).toBe("credential_unavailable");
  });

  it("the PATCH body still refuses a displayName on a selection (#1180)", () => {
    const bad = OrganizationAiModelsPatchRequestBodySchema.safeParse({
      selections: { agent: { ...sel, displayName: "Claude Haiku 4.5" } },
    });
    expect(bad.success).toBe(false);
  });
});
