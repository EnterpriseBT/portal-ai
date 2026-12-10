const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ModelAttributionLabelUI } =
  await import("../components/ModelAttributionLabel.component");

describe("ModelAttributionLabelUI (#1178)", () => {
  it("names the model and the account, linking to the settings", async () => {
    const { container } = render(
      <ModelAttributionLabelUI
        displayName="Claude Haiku 4.5"
        accountName="Portals AI"
        verb="Suggested by"
        href="/settings?tab=organization"
      />
    );
    const link = screen.getByRole("link", {
      name: "Suggested by Claude Haiku 4.5 · Portals AI. Open AI model settings",
    });
    expect(link).toHaveAttribute("href", "/settings?tab=organization");
    expect(link).toHaveTextContent("Claude Haiku 4.5 · Portals AI");
    expect(container).toHaveTextContent("Suggested by Claude Haiku 4.5");
    await expectNoAxeViolations(container);
  });

  it("omits the verb when none is given", () => {
    render(
      <ModelAttributionLabelUI
        displayName="Claude Sonnet 4.6"
        accountName="Acme IT"
        href="/settings"
      />
    );
    expect(
      screen.getByRole("link", {
        name: "Claude Sonnet 4.6 · Acme IT. Open AI model settings",
      })
    ).toBeInTheDocument();
  });
});
