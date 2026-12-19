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

describe("ViewerSourcePickerUI on a pin of a view or an entity (#1389)", () => {
  const user = userEvent.setup();
  const base = (
    entityReadable: boolean,
    views: Array<{ id: string; label: string }>,
    effectiveViewId: string | null
  ) => ({
    key: "source",
    entityLabel: "Deals",
    connectorEntityId: "e-1",
    entityReadable,
    views,
    chosenViewId: null,
    effectiveViewId,
  });

  it("offers the whole entity first, and chooses it as null", async () => {
    const onChoose = jest.fn();
    const { container } = render(
      <ViewerSourcePickerUI
        sources={[base(true, [{ id: "v-w", label: "West deals" }], "v-w")]}
        onChoose={onChoose}
      />
    );
    const select = screen.getByRole("combobox", { name: "Deals" });
    expect(select).toHaveTextContent("West deals");
    expect(screen.getByText(/among the ones you can read/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
    await user.click(select);
    const options = within(await screen.findByRole("listbox")).getAllByRole(
      "option"
    );
    expect(options.map((o) => o.textContent)).toEqual([
      "All of Deals",
      "West deals",
    ]);
    await user.click(options[0]!);
    expect(onChoose).toHaveBeenCalledWith("source", null);
  });

  it("shows the whole entity as the base when it's the reader's only one", () => {
    render(
      <ViewerSourcePickerUI
        sources={[base(true, [], null)]}
        onChoose={jest.fn()}
      />
    );
    expect(screen.getByTestId("viewer-source-source")).toHaveTextContent(
      "All of Deals"
    );
  });

  it("says when the reader can't read any of the entity", async () => {
    const { container } = render(
      <ViewerSourcePickerUI
        sources={[base(false, [], null)]}
        onChoose={jest.fn()}
      />
    );
    expect(screen.getByTestId("viewer-source-source")).toHaveTextContent(
      "You can't read any of Deals"
    );
    await expectNoAxeViolations(container);
  });
});
