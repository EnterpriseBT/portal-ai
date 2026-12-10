const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ModelAttributionLabelUI, ModelAttributionLabel } =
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

describe("ModelAttributionLabel (#1180)", () => {
  const MODEL = {
    modelId: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    account: "platform" as const,
  };

  afterEach(() => {
    delete (window as { __RUNTIME_CONFIG__?: unknown }).__RUNTIME_CONFIG__;
  });

  it("renders nothing without a model", () => {
    const { container } = render(
      <>
        <ModelAttributionLabel model={null} />
        <ModelAttributionLabel model={undefined} />
      </>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("names the hosted account and links to the AI models section", async () => {
    const { container } = render(
      <ModelAttributionLabel model={MODEL} verb="Written by" />
    );
    const link = screen.getByRole("link", {
      name: "Written by Claude Sonnet 4.6 · Portals AI. Open AI model settings",
    });
    expect(link).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/settings\?tab=organization#ai-models$/)
    );
    await expectNoAxeViolations(container);
  });

  it("names a residency install's own account", () => {
    (window as { __RUNTIME_CONFIG__?: unknown }).__RUNTIME_CONFIG__ = {
      DEPLOY_MODE: "residency",
      AI_PLATFORM_ACCOUNT_NAME: "Acme IT",
    };
    render(<ModelAttributionLabel model={MODEL} />);
    expect(
      screen.getByRole("link", {
        name: "Claude Sonnet 4.6 · Acme IT. Open AI model settings",
      })
    ).toBeInTheDocument();
  });
});
