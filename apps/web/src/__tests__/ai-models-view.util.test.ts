import {
  agentChangeLosesContext,
  aiModelChanges,
  aiModelGroup,
  aiModelSelections,
  toAiModelRoleViews,
} from "../utils/ai-models-view.util";
import type {
  OrganizationAiModelRole,
  OrganizationAiModelsGetResponsePayload,
} from "@portalai/core/contracts";
import {
  DEFAULT_ROLES,
  GPT,
  HAIKU,
  MIXED_ROLES,
  MULTI_PROVIDER_ROLES,
  SONNET,
} from "../stories/ai-models-fixtures";

describe("ai-models-view.util (#1178)", () => {
  it("groups the agent and chart builder as Portal, the rest as setup", () => {
    expect(aiModelGroup("agent")).toBe("portal");
    expect(aiModelGroup("chart_codegen")).toBe("portal");
    expect(aiModelGroup("view_filter_suggester")).toBe("setup");
  });

  it("lists only edits that differ from what's saved, naming both sides", () => {
    expect(
      aiModelChanges(MIXED_ROLES, {
        agent: HAIKU.modelId, // already saved
        chart_codegen: SONNET.modelId,
        view_filter_suggester: null,
      })
    ).toEqual([
      {
        role: "chart_codegen",
        name: "Chart builder",
        from: "Default (Claude Opus 4.8)",
        to: "Claude Sonnet 4.6",
      },
      {
        role: "view_filter_suggester",
        name: "View filter suggester",
        from: "Claude Sonnet 4.5",
        to: "Default (Claude Haiku 4.5)",
      },
    ]);
  });

  it("turns Use default into null, and stores any picked model", () => {
    expect(
      aiModelSelections(MIXED_ROLES, {
        agent: null,
        chart_codegen: SONNET.modelId,
      })
    ).toEqual({
      agent: null,
      chart_codegen: { modelId: SONNET.modelId, account: "platform" },
    });
    expect(aiModelSelections(DEFAULT_ROLES, { agent: null })).toEqual({});
    // Picking the current default is a choice, not "follow the default".
    expect(aiModelSelections(DEFAULT_ROLES, { agent: SONNET.modelId })).toEqual(
      { agent: { modelId: SONNET.modelId, account: "platform" } }
    );
  });

  it("compares the agent's next provider with what it runs on now", () => {
    // Saved model retired: it runs on the Anthropic default, so another
    // Anthropic model keeps the context.
    const retired = DEFAULT_ROLES.map((r) =>
      r.role === "agent"
        ? {
            ...r,
            selectedModelId: "claude-sonnet-3-7",
            fallback: "retired" as const,
          }
        : r
    );
    expect(agentChangeLosesContext(retired, { agent: HAIKU.modelId })).toBe(
      false
    );
    // An id it can't place doesn't warn.
    expect(
      agentChangeLosesContext(DEFAULT_ROLES, { agent: "unknown-model" })
    ).toBe(false);
  });

  it("warns only when the agent changes provider", () => {
    expect(
      agentChangeLosesContext(DEFAULT_ROLES, { agent: HAIKU.modelId })
    ).toBe(false);
    expect(
      agentChangeLosesContext(MULTI_PROVIDER_ROLES, { agent: GPT.modelId })
    ).toBe(true);
    expect(
      agentChangeLosesContext(MULTI_PROVIDER_ROLES, {
        chart_codegen: SONNET.modelId,
      })
    ).toBe(false);
  });
});

describe("toAiModelRoleViews (#1180)", () => {
  const choice = (
    modelId: string,
    displayName: string,
    provider: OrganizationAiModelRole["default"]["provider"] = "anthropic"
  ) => ({ modelId, displayName, retiresOn: null, provider });
  const role = (
    over: Partial<OrganizationAiModelRole> = {}
  ): OrganizationAiModelRole => ({
    role: "agent",
    name: "Portal agent",
    description: "Answers questions.",
    sends: "Your messages.",
    default: choice("sonnet", "Claude Sonnet 4.6"),
    selected: null,
    effective: {
      ...choice("sonnet", "Claude Sonnet 4.6"),
      account: "platform",
      credentialId: null,
      accountName: null,
    },
    fallback: null,
    choices: [choice("sonnet", "Claude Sonnet 4.6")],
    excluded: [choice("gpt", "GPT-5", "openai")],
    orgChoices: [],
    ...over,
  });
  const payload = (
    ...roles: OrganizationAiModelRole[]
  ): OrganizationAiModelsGetResponsePayload => ({ roles });

  it("names providers and the account, and keeps the plan's excluded models", () => {
    const [view] = toAiModelRoleViews(payload(role()), () => "Acme IT");
    expect(view).toMatchObject({
      role: "agent",
      sends: "Your messages.",
      selectedModelId: null,
      account: "platform",
      accountName: "Acme IT",
      default: { modelId: "sonnet", provider: "Anthropic" },
      effective: { provider: "Anthropic" },
      excluded: [{ modelId: "gpt", provider: "OpenAI" }],
    });
  });

  it("carries a saved choice, its name and the fallback reason", () => {
    const [view] = toAiModelRoleViews(
      payload(
        role({
          selected: {
            modelId: "opus",
            account: "platform",
            credentialId: null,
            accountName: null,
            displayName: "Claude Opus 4.8",
          },
          fallback: { reason: "not_in_plan" },
        })
      ),
      () => "Portals AI"
    );
    expect(view.selectedModelId).toBe("opus");
    expect(view.selectedName).toBe("Claude Opus 4.8");
    expect(view.fallback).toBe("not_in_plan");
  });

  it("names a saved model the catalog dropped by its id", () => {
    const [view] = toAiModelRoleViews(
      payload(
        role({
          selected: {
            modelId: "old-model",
            account: "platform",
            credentialId: null,
            accountName: null,
            displayName: null,
          },
          fallback: { reason: "not_in_install" },
        })
      ),
      () => "Portals AI"
    );
    expect(view.selectedName).toBe("old-model");
  });
});
