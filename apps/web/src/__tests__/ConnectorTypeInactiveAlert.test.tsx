const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ConnectorTypeInactiveAlertUI, CONNECTOR_TYPE_INACTIVE_MESSAGE } =
  await import("../components/ConnectorTypeInactiveAlert.component");

// #1276: a connection of a type the install doesn't offer says so.
describe("ConnectorTypeInactiveAlertUI", () => {
  it("states that the type isn't offered, as a status", () => {
    render(<ConnectorTypeInactiveAlertUI />);
    expect(screen.getByRole("status")).toHaveTextContent(
      CONNECTOR_TYPE_INACTIVE_MESSAGE
    );
  });

  it("has no axe violations", async () => {
    const { container } = render(<ConnectorTypeInactiveAlertUI />);
    await expectNoAxeViolations(container);
  });
});
