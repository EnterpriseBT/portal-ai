import { describe, it, expect } from "@jest/globals";

import {
  formatAgentTurns,
  formatSeats,
  formatRoleModels,
  formatProviderNames,
} from "../../utils/tier-display.util.js";
import { formatSeats as barrelFormatSeats } from "../../utils/index.js";

// #1183: one wording for a plan's facts, shared by the app's Billing cards
// and the marketing site's pricing page, so the two can't drift apart.

describe("formatAgentTurns", () => {
  it("joins both windows", () => {
    expect(formatAgentTurns({ perMin: 10, perDay: 75 })).toBe(
      "10/min · 75/day"
    );
  });

  it("shows only the window that is set", () => {
    expect(formatAgentTurns({ perMin: null, perDay: 1200 })).toBe("1,200/day");
    expect(formatAgentTurns({ perMin: 5, perDay: null })).toBe("5/min");
  });

  it("reads Unlimited when neither window is set", () => {
    expect(formatAgentTurns({ perMin: null, perDay: null })).toBe("Unlimited");
  });
});

describe("formatSeats", () => {
  it("counts seats, singular for one", () => {
    expect(formatSeats(1)).toBe("Up to 1 seat");
    expect(formatSeats(25)).toBe("Up to 25 seats");
  });

  it("reads Unlimited for null", () => {
    expect(formatSeats(null)).toBe("Unlimited");
  });

  it("is exported from the utils barrel", () => {
    expect(barrelFormatSeats).toBe(formatSeats);
  });
});

describe("formatRoleModels", () => {
  it("labels each feature and marks the first model as its default", () => {
    expect(
      formatRoleModels([
        {
          role: "agent",
          models: [
            { displayName: "Claude Sonnet 4.6" },
            { displayName: "Claude Haiku 4.5" },
          ],
        },
        { role: "chart_codegen", models: [{ displayName: "Claude Opus 4.8" }] },
      ])
    ).toEqual([
      {
        label: "Portal agent",
        value: "Claude Sonnet 4.6 (default), Claude Haiku 4.5",
      },
      { label: "Chart builder", value: "Claude Opus 4.8 (default)" },
    ]);
  });
});

describe("formatProviderNames", () => {
  it("names each provider once, in first-seen order", () => {
    expect(formatProviderNames(["anthropic", "bedrock", "anthropic"])).toEqual([
      "Anthropic",
      "Amazon Bedrock",
    ]);
  });

  it("is empty for no providers", () => {
    expect(formatProviderNames([])).toEqual([]);
  });
});
