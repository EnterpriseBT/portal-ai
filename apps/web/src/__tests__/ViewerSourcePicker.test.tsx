import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, expectNoAxeViolations, within } =
  await import("./test-utils");
const { ViewerSourcePickerUI } =
  await import("../components/ViewerSourcePicker.component");

const source = (
  key: string,
  views: Array<{ id: string; label: string }>,
  effectiveViewId = views[0]?.id ?? null
) => ({
  key,
  entityLabel: key.charAt(0).toUpperCase() + key.slice(1),
  connectorEntityId: "e-1",
  views,
  chosenViewId: null,
  effectiveViewId,
});

describe("ViewerSourcePickerUI (#1248)", () => {
  const user = userEvent.setup();

  it("names each source's data, its one view, or that there's none", async () => {
    const { container } = render(
      <ViewerSourcePickerUI
        sources={[
          source("invoices", [{ id: "v-w", label: "West invoices" }]),
          source("deals", []),
        ]}
        onChoose={jest.fn()}
      />
    );
    const invoices = screen.getByTestId("viewer-source-invoices");
    expect(invoices).toHaveTextContent("West invoices");
    expect(invoices).toHaveAccessibleDescription("Invoices");
    const deals = screen.getByTestId("viewer-source-deals");
    expect(deals).toHaveTextContent("No view you can read");
    expect(deals).toHaveAccessibleDescription("Deals");
    expect(screen.getAllByText(/every column this pin uses/)).toHaveLength(1);
    await expectNoAxeViolations(container);
  });

  it("offers a choice among several views, showing the one in use", async () => {
    const onChoose = jest.fn();
    const { container } = render(
      <ViewerSourcePickerUI
        sources={[
          source(
            "invoices",
            [
              { id: "v-all", label: "All invoices" },
              { id: "v-w", label: "West invoices" },
            ],
            "v-w"
          ),
        ]}
        onChoose={onChoose}
      />
    );
    const select = screen.getByRole("combobox", { name: "Invoices" });
    expect(select).toHaveTextContent("West invoices");
    await expectNoAxeViolations(container);
    await user.click(select);
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "All invoices",
      })
    );
    expect(onChoose).toHaveBeenCalledWith("invoices", "v-all");
  });

  it("names each source when there are several, and holds the one saving", () => {
    render(
      <ViewerSourcePickerUI
        sources={[
          source("invoices", [
            { id: "a", label: "All invoices" },
            { id: "b", label: "West invoices" },
          ]),
          source("deals", [
            { id: "c", label: "All deals" },
            { id: "d", label: "Big deals" },
          ]),
        ]}
        onChoose={jest.fn()}
        pendingKey="deals"
      />
    );
    expect(
      screen.getByRole("combobox", { name: "Invoices" })
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("combobox", { name: "Deals" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });
});
