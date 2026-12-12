const { render, screen, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { ConnectorAvatarUI } =
  await import("../components/ConnectorAvatar.component");

describe("ConnectorAvatarUI (#1277)", () => {
  it.each([
    "sandbox",
    "file-upload",
    "google-sheets",
    "microsoft-excel",
    "rest-api",
  ])(
    "draws the %s connector's icon from the app, hidden from assistive tech",
    async (slug) => {
      const { container } = render(
        <ConnectorAvatarUI slug={slug} label="Connector" />
      );
      const icon = screen.getByTestId("connector-icon");
      expect(icon).toHaveAttribute("aria-hidden", "true");
      // The icon file loads on first use, then fills the icon box.
      await waitFor(() => expect(icon.querySelector("svg")).not.toBeNull());
      // Nothing is fetched: there is no image element at all.
      expect(container.querySelector("img")).toBeNull();
      expect(screen.queryByText("C")).not.toBeInTheDocument();
      await expectNoAxeViolations(container);
    }
  );

  it("shows the first letter of the name for a connector with no icon", async () => {
    const { container } = render(
      <ConnectorAvatarUI slug="postgres" label="postgres prod" />
    );
    expect(screen.getByText("P")).toBeInTheDocument();
    expect(screen.queryByTestId("connector-icon")).not.toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("shows the letter when the definition hasn't loaded", () => {
    render(<ConnectorAvatarUI slug={undefined} label="Sales sheet" />);
    expect(screen.getByText("S")).toBeInTheDocument();
  });
});
