const { render, expectNoAxeViolations } = await import("./test-utils");
const { AiProviderLogoUI } =
  await import("../components/AiProviderLogo.component");

describe("AiProviderLogoUI (#1178)", () => {
  it("draws a bundled provider's mark, hidden from assistive tech", async () => {
    const { container } = render(<AiProviderLogoUI provider="anthropic" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("data-provider", "anthropic");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg.querySelector("path")?.getAttribute("d")).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it("shows a neutral icon for a provider without a bundled mark", () => {
    const { container } = render(<AiProviderLogoUI provider="openai" />);
    const svg = container.querySelector("svg")!;
    expect(svg).not.toHaveAttribute("data-provider");
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });
});
