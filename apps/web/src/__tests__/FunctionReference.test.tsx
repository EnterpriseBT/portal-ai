import { jest } from "@jest/globals";
import React from "react";

import {
  FUNCTION_LIBRARY,
  isLibraryFunction,
  type LibraryFunction,
} from "@portalai/core/registries";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { FunctionReferenceUI } =
  await import("../components/FunctionReference.component");

const LIBRARY = FUNCTION_LIBRARY.filter(isLibraryFunction);
const byName = (name: string) => LIBRARY.find((e) => e.name === name)!;

/** Expansion is controlled (#365); this harness holds the set. */
const Controlled: React.FC<{
  entries?: readonly LibraryFunction[];
  groupByFamily?: boolean;
  initialExpanded?: string[];
}> = ({ entries = LIBRARY, groupByFamily = true, initialExpanded = [] }) => {
  const [expanded, setExpanded] = React.useState<Set<string>>(
    () => new Set(initialExpanded)
  );
  return (
    <FunctionReferenceUI
      entries={entries}
      groupByFamily={groupByFamily}
      expandedSlugs={expanded}
      onToggleEntry={(slug) =>
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(slug)) next.delete(slug);
          else next.add(slug);
          return next;
        })
      }
    />
  );
};

describe("FunctionReferenceUI (#1370)", () => {
  it("lists every library function under its family's heading", () => {
    render(<Controlled />);
    expect(
      screen.getByRole("heading", { level: 3, name: "Financial" })
    ).toBeInTheDocument();
    const financial = screen.getByTestId("function-family-financial");
    expect(
      within(financial).getByRole("heading", { level: 4, name: /^PMT/ })
    ).toBeInTheDocument();
    expect(within(financial).getByTestId("function-entry-pmt")).toBeVisible();
    expect(screen.getAllByTestId(/^function-entry-[a-z0-9-]+$/)).toHaveLength(
      LIBRARY.length
    );
  });

  it("opens an entry to its signature, arguments, example and NULL rule", async () => {
    render(<Controlled entries={[byName("PMT")]} />);
    await userEvent.click(screen.getByRole("button", { name: /^PMT/ }));
    const entry = screen.getByTestId("function-entry-pmt");
    expect(
      within(entry).getByText("PMT(rate, nper, pv, [fv], [type])")
    ).toBeVisible();
    expect(within(entry).getByText("Arguments")).toBeVisible();
    expect(within(entry).getByText("rate")).toBeVisible();
    expect(within(entry).getByText(byName("PMT").example)).toBeVisible();
    expect(within(entry).getByText("Returns NULL when")).toBeVisible();
  });

  it("notes a function whose result changes with the clock", () => {
    render(
      <Controlled entries={[byName("TODAY")]} initialExpanded={["today"]} />
    );
    expect(
      screen.getByText("Its result changes with the current date and time.")
    ).toBeVisible();
  });

  it("keeps a search's order, without headings", () => {
    render(
      <Controlled
        entries={[byName("DSCR"), byName("PMT")]}
        groupByFamily={false}
      />
    );
    expect(screen.queryByTestId(/^function-family-/)).not.toBeInTheDocument();
    expect(
      screen.getAllByTestId(/^function-entry-/).map((el) => el.dataset.testid)
    ).toEqual(["function-entry-dscr", "function-entry-pmt"]);
  });

  it("has no axe violations, with an entry open", async () => {
    const { container } = render(
      <Controlled
        entries={LIBRARY.filter((e) => e.family === "financial")}
        initialExpanded={["pmt"]}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("reports a toggle by slug", async () => {
    const onToggleEntry = jest.fn();
    render(
      <FunctionReferenceUI
        entries={[byName("PERIOD_OF")]}
        groupByFamily={false}
        expandedSlugs={new Set()}
        onToggleEntry={onToggleEntry}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^PERIOD_OF/ }));
    expect(onToggleEntry).toHaveBeenCalledWith("period-of");
  });
});
