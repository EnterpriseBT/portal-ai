/**
 * TierDetailsDialogUI (#1183): a plan's full lists (toolpacks, AI providers,
 * each AI feature's models) in a dialog its Billing card opens, so the card
 * stays short as the catalog grows. Props-only.
 */

import { jest } from "@jest/globals";
import type { BillingTier } from "@portalai/core/contracts";

const { expectNoAxeViolations, render, screen, within } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { TierDetailsDialogUI } =
  await import("../components/TierDetailsDialog.component");

const sonnet = {
  modelId: "claude-sonnet-4-6",
  displayName: "Claude Sonnet 4.6",
  retiresOn: null,
  provider: "anthropic" as const,
};
const haiku = {
  ...sonnet,
  modelId: "claude-haiku-4-5-20251001",
  displayName: "Claude Haiku 4.5",
};

const tier = {
  slug: "plus",
  displayName: "Plus",
  policy: {
    entitlements: { builtinToolpacks: ["data_query", "web_search"] },
  },
  models: [
    { role: "agent", models: [sonnet, haiku] },
    { role: "chart_codegen", models: [{ ...sonnet, provider: "bedrock" }] },
  ],
} as unknown as BillingTier;

describe("TierDetailsDialogUI", () => {
  it("doesn't render when closed", () => {
    render(
      <TierDetailsDialogUI tier={tier} open={false} onClose={jest.fn()} />
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the plan's toolpacks as chips, its providers with their marks, and each feature's models", async () => {
    render(<TierDetailsDialogUI tier={tier} open onClose={jest.fn()} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Plus plan details",
    });

    const packs = within(dialog).getByRole("list", { name: "Toolpacks" });
    expect(
      within(packs)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(["Data Query", "Web Search"]);

    const providers = within(dialog).getByRole("list", {
      name: "AI providers",
    });
    const items = within(providers).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Anthropic",
      "Amazon Bedrock",
    ]);
    expect(
      items[0].querySelector('[data-provider="anthropic"]')
    ).not.toBeNull();

    expect(within(dialog).getByText("Portal agent")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Claude Sonnet 4.6 (default), Claude Haiku 4.5")
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Chart builder")).toBeInTheDocument();

    await expectNoAxeViolations(dialog);
  });

  it("says None for a plan with no toolpacks, and omits empty model sections", async () => {
    const bare = {
      ...tier,
      policy: { entitlements: { builtinToolpacks: [] } },
      models: [],
    } as unknown as BillingTier;
    render(<TierDetailsDialogUI tier={bare} open onClose={jest.fn()} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("None")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("list", { name: "AI providers" })
    ).toBeNull();
    await expectNoAxeViolations(dialog);
  });

  it("closes from its close button", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(<TierDetailsDialogUI tier={tier} open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
  });
});
