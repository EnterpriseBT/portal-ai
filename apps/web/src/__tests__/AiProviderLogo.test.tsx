const { render, waitFor, expectNoAxeViolations } = await import("./test-utils");
const { AiProviderLogoUI } =
  await import("../components/AiProviderLogo.component");

describe("AiProviderLogoUI (#1178, #1269)", () => {
  it.each(["anthropic", "openai", "bedrock", "azure", "vertex"] as const)(
    "draws %s's official mark, hidden from assistive tech",
    async (provider) => {
      const { container } = render(<AiProviderLogoUI provider={provider} />);
      const svg = container.querySelector("svg")!;
      expect(svg).toHaveAttribute("data-provider", provider);
      expect(svg).toHaveAttribute("aria-hidden", "true");
      // The brand file loads on first use, then fills the icon box.
      const mark = await waitFor(() => {
        const inner = svg.querySelector("svg");
        expect(inner).not.toBeNull();
        return inner!;
      });
      expect(mark).toHaveAttribute("width", "100%");
      await expectNoAxeViolations(container);
    }
  );

  it("shows a neutral icon for an OpenAI-compatible endpoint", async () => {
    const { container } = render(
      <AiProviderLogoUI provider="openai-compatible" />
    );
    const svg = container.querySelector("svg")!;
    expect(svg).not.toHaveAttribute("data-provider");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg.querySelector("svg")).toBeNull();
    await expectNoAxeViolations(container);
  });
});
