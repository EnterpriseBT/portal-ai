import "@testing-library/jest-dom";
import { screen } from "@testing-library/react";

import { render } from "./test-utils";
import { modelAttributionLabels } from "../utils/model-attribution.util";

const HAIKU = {
  modelId: "claude-haiku-4-5-20251001",
  displayName: "Claude Haiku 4.5",
  account: "platform" as const,
};
const SONNET = {
  modelId: "claude-sonnet-4-6",
  displayName: "Claude Sonnet 4.6",
  account: "platform" as const,
};

describe("modelAttributionLabels (#1180)", () => {
  it("is null when no model ran", () => {
    expect(modelAttributionLabels([], "Suggested by")).toBeNull();
    expect(modelAttributionLabels(undefined, "Suggested by")).toBeNull();
  });

  it("gives one label per model, each linking to the AI model settings", () => {
    render(
      <div>{modelAttributionLabels([HAIKU, SONNET], "Suggested by")}</div>
    );
    const links = screen.getAllByRole("link", { name: /^Suggested by/ });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName(/Claude Haiku 4\.5/);
    expect(links[1]).toHaveAccessibleName(/Claude Sonnet 4\.6/);
  });
});
