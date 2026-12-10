import {
  agentChangeLosesContext,
  aiModelChanges,
  aiModelGroup,
  aiModelSelections,
} from "../utils/ai-models-view.util";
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
