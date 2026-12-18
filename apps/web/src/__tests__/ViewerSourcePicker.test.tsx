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
  connectorEntityId: "e-1",
  views,
  chosenViewId: null,
  effectiveViewId,
});

describe("ViewerSourcePickerUI (#1248)", () => {
  const user = userEvent.setup();

  it("names a single view, and says when there is none", async () => {
    const { container } = render(
      <ViewerSourcePickerUI
        sources={[
          source("invoices", [{ id: "v-w", label: "West invoices" }]),
          source("deals", []),
        ]}
        onChoose={jest.fn()}
      />
    );
    expect(screen.getByTestId("viewer-source-invoices")).toHaveTextContent(
      "West invoices"
    );
    expect(screen.getByTestId("viewer-source-deals")).toHaveTextContent(
      /can't read any view/
    );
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
    const select = screen.getByRole("combobox", { name: "View" });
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
      screen.getByRole("combobox", { name: "View for invoices" })
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("combobox", { name: "View for deals" })
    ).toHaveAttribute("aria-disabled", "true");
  });
});
