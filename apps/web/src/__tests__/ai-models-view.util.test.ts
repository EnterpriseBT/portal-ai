import {
  accountChoicesFor,
  agentChangeLosesContext,
  aiModelChanges,
  aiModelGroup,
  aiModelSelections,
  moveToAccountSelections,
  pausedMessage,
  toAiModelRoleViews,
  accountRoleChoices,
} from "../utils/ai-models-view.util";
import type {
  OrganizationAiModelRole,
  OrganizationAiModelsGetResponsePayload,
} from "@portalai/core/contracts";
import type { AiModelRoleView } from "../utils/ai-models-view.util";
import {
  ACCOUNT_OPTIONS,
  DEFAULT_ROLES,
  GPT,
  OPUS,
  ORG_ROLES,
  OWN_ONLY,
  HAIKU,
  MIXED_ROLES,
  MULTI_PROVIDER_ROLES,
  PAUSED_ROLES,
  PLAN_PAUSED_ROLES,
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

  it("carries why an org account can't serve, and null otherwise (#1181)", () => {
    const [paused] = toAiModelRoleViews(
      payload(
        role({
          fallback: {
            reason: "credential_unavailable",
            accountProblem: "not_entitled",
          },
        })
      ),
      () => "Portals AI"
    );
    expect(paused.accountProblem).toBe("not_entitled");
    const [plain] = toAiModelRoleViews(payload(role()), () => "Portals AI");
    expect(plain.accountProblem).toBeNull();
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

  describe("the org's own accounts (#1181)", () => {
    const [ANTHROPIC, OPENAI] = ACCOUNT_OPTIONS;
    const names = (id: string | null) =>
      id === null
        ? "Portals AI"
        : (ACCOUNT_OPTIONS.find((a) => a.id === id)?.name ?? id);

    it("offers a role only the accounts whose provider has a model for it", () => {
      const agent = ORG_ROLES.find((r) => r.role === "agent")!;
      const reader = ORG_ROLES.find((r) => r.role === "spreadsheet_interpret")!;
      expect(accountChoicesFor(agent, ACCOUNT_OPTIONS)).toEqual([
        ANTHROPIC,
        OPENAI,
      ]);
      expect(accountChoicesFor(reader, ACCOUNT_OPTIONS)).toEqual([ANTHROPIC]);
      expect(accountChoicesFor(DEFAULT_ROLES[0], ACCOUNT_OPTIONS)).toEqual([]);
    });

    it("keeps a role's own account in its choices when the plan offers it no org models", () => {
      const [agent] = PLAN_PAUSED_ROLES;
      expect(accountChoicesFor(agent, ACCOUNT_OPTIONS)).toEqual([ANTHROPIC]);
      // A removed account still shows, by the name the role reports.
      expect(accountChoicesFor(agent, [])).toEqual([
        {
          id: "cred-1",
          name: "Acme Anthropic key",
          providerId: agent.effective.providerId,
        },
      ]);
    });

    it("says why AI is paused, by the account's problem", () => {
      const [agent] = PAUSED_ROLES;
      const say = (accountProblem: AiModelRoleView["accountProblem"]) =>
        pausedMessage({ ...agent, accountProblem }, "Portals AI");
      expect(say("rejected")).toBe(
        "AI is paused for Portal agent: the provider didn't accept the key for Acme Anthropic key. Replace its key, or move this feature to another account."
      );
      expect(say("not_entitled")).toBe(
        "AI is paused for Portal agent: your plan doesn't include your own provider accounts. Move this feature back to Portals AI's account, or upgrade your plan."
      );
      expect(say("not_allowed")).toContain(
        "this installation no longer allows Acme Anthropic key's provider"
      );
      expect(say("missing")).toContain("its provider account no longer exists");
      expect(say("unreadable")).toBe(
        "AI is paused for Portal agent: the saved key for Acme Anthropic key can't be read. Replace its key, or move this feature to another account."
      );
      expect(say("model_unavailable")).toContain(
        "Acme Anthropic key can't run this feature's model"
      );
      expect(say(null)).toBe(
        "AI is paused for Portal agent: Acme Anthropic key can't be used. Move this feature to another account."
      );
    });

    it("an account change alone is a change, and saves the model on the new account", () => {
      const changes = aiModelChanges(
        ORG_ROLES,
        { chart_codegen: OPUS.modelId },
        { chart_codegen: "cred-1" },
        names
      );
      expect(changes).toEqual([
        {
          role: "chart_codegen",
          name: "Chart builder",
          from: "Default (Claude Opus 4.8) on Portals AI",
          to: "Claude Opus 4.8 on Acme Anthropic key",
        },
      ]);
      expect(
        aiModelSelections(
          ORG_ROLES,
          { chart_codegen: OPUS.modelId },
          { chart_codegen: "cred-1" }
        )
      ).toEqual({
        chart_codegen: {
          modelId: OPUS.modelId,
          account: "org",
          credentialId: "cred-1",
        },
      });
      // Back to the platform's account, following its default.
      expect(
        aiModelSelections(ORG_ROLES, { agent: null }, { agent: null })
      ).toEqual({ agent: null });
      // Re-choosing the saved account and model is no change.
      expect(aiModelChanges(ORG_ROLES, {}, { agent: "cred-1" }, names)).toEqual(
        []
      );
    });

    it("moving the agent to another account warns, whatever the model", () => {
      expect(
        agentChangeLosesContext(
          ORG_ROLES,
          { agent: GPT.modelId },
          {
            agent: "cred-2",
          }
        )
      ).toBe(true);
      expect(
        agentChangeLosesContext(
          ORG_ROLES,
          { agent: SONNET.modelId },
          {
            agent: null,
          }
        )
      ).toBe(true);
      expect(agentChangeLosesContext(ORG_ROLES, { agent: HAIKU.modelId })).toBe(
        false
      );
    });

    it('"Use this key for" ticks the roles already on the provider, and moves each with its model', () => {
      const roles = accountRoleChoices(ORG_ROLES, OPENAI);
      expect(roles).toEqual([
        { role: "agent", name: "Portal agent", checked: false },
      ]);
      const anthropic = accountRoleChoices(
        DEFAULT_ROLES.map((r) => ({
          ...r,
          orgChoices: [r.default],
        })),
        ANTHROPIC
      );
      expect(anthropic.every((r) => r.checked)).toBe(true);
      expect(moveToAccountSelections(ORG_ROLES, OPENAI, ["agent"])).toEqual({
        agent: { modelId: GPT.modelId, account: "org", credentialId: "cred-2" },
      });
      expect(
        moveToAccountSelections(ORG_ROLES, ANTHROPIC, ["chart_codegen"])
      ).toEqual({
        chart_codegen: {
          modelId: OPUS.modelId,
          account: "org",
          credentialId: "cred-1",
        },
      });
    });
  });

  it("keeps a role on its org account when it picks a model offered only there (code review #5)", () => {
    expect(aiModelSelections(ORG_ROLES, { agent: OWN_ONLY.modelId })).toEqual({
      agent: {
        modelId: OWN_ONLY.modelId,
        account: "org",
        credentialId: "cred-1",
      },
    });
    const [change] = aiModelChanges(ORG_ROLES, { agent: OWN_ONLY.modelId });
    expect(change.to).toContain(OWN_ONLY.displayName);
  });
});
