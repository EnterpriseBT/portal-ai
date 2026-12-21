import { jest } from "@jest/globals";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { ClearStoredValueButton } =
  await import("../components/ClearStoredValueButton.component");

describe("ClearStoredValueButton", () => {
  it("names the field and calls onToggle", async () => {
    const onToggle = jest.fn();
    render(
      <ClearStoredValueButton
        fieldLabel="Due"
        cleared={false}
        onToggle={onToggle}
      />
    );
    const button = screen.getByRole("button", {
      name: "Clear stored value of Due",
    });
    expect(button).toHaveTextContent("Clear stored value");
    await userEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("offers to keep the value once cleared", () => {
    render(
      <ClearStoredValueButton fieldLabel="Due" cleared onToggle={jest.fn()} />
    );
    expect(
      screen.getByRole("button", { name: "Keep stored value of Due" })
    ).toBeInTheDocument();
  });

  it("does nothing while the save is pending", async () => {
    const onToggle = jest.fn();
    render(
      <ClearStoredValueButton
        fieldLabel="Due"
        cleared={false}
        onToggle={onToggle}
        pending
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Clear stored value of Due/ })
    );
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <ClearStoredValueButton
        fieldLabel="Due"
        cleared={false}
        onToggle={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });
});
