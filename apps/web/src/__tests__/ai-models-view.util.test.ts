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

  it("turns the default into null and a model into a platform selection", () => {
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
