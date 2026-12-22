import React from "react";
import { jest } from "@jest/globals";
import { render, screen, fireEvent, within } from "@testing-library/react";

import userEvent from "@testing-library/user-event";

import { DataTableBlock } from "../../ui/DataTableBlock";
import { expectNoAxeViolations } from "../axe.util";

describe("DataTableBlock", () => {
  // #1407: an agent's table shows an instant column in the viewer's zone.
  describe("instant columns (#1407)", () => {
    const zone = { timeZone: "America/New_York", fallback: false };
    const rows = [
      {
        at: "2025-12-15T19:30:00Z",
        note: "2025-12-15T19:30:00Z",
        day: "2025-12-15",
      },
      { at: "2025-12-16T09:00:00-05:00", note: "free text", day: "2025-12-16" },
    ];

    it("formats a column of offset instants, with the zone in its header", () => {
      render(
        <DataTableBlock
          label="Results"
          columns={["at", "note", "day"]}
          rows={rows}
          zone={zone}
        />
      );
      expect(screen.getByText("at (America/New_York)")).toBeInTheDocument();
      expect(screen.getByText("15 Dec 2025, 14:30")).toBeInTheDocument();
      expect(screen.getByText("16 Dec 2025, 09:00")).toBeInTheDocument();
    });

    it("formats Postgres's own timestamptz text, hour-only offsets included", () => {
      render(
        <DataTableBlock
          label="Results"
          columns={["created_at"]}
          rows={[
            { created_at: "2025-12-15 14:30:00-05" },
            { created_at: "2025-12-16 14:00:00.5+00" },
          ]}
          zone={zone}
        />
      );
      expect(
        screen.getByText("created_at (America/New_York)")
      ).toBeInTheDocument();
      expect(screen.getByText("15 Dec 2025, 14:30")).toBeInTheDocument();
      expect(screen.getByText("16 Dec 2025, 09:00")).toBeInTheDocument();
    });

    it("leaves a mixed column and a zoneless date as returned", () => {
      render(
        <DataTableBlock
          label="Results"
          columns={["at", "note", "day"]}
          rows={rows}
          zone={zone}
        />
      );
      expect(screen.getByText("note")).toBeInTheDocument();
      expect(screen.getByText("free text")).toBeInTheDocument();
      expect(screen.getByText("2025-12-15")).toBeInTheDocument();
    });

    it("shows values as returned when no zone is given", () => {
      render(<DataTableBlock label="Results" columns={["at"]} rows={rows} />);
      expect(screen.getByText("at")).toBeInTheDocument();
      expect(screen.getByText("2025-12-15T19:30:00Z")).toBeInTheDocument();
    });
  });

  const columns = ["id", "name", "revenue"];
  const rows = [
    { id: 1, name: "Alice", revenue: 100 },
    { id: 2, name: "Bob", revenue: 200 },
    { id: 3, name: "Charlie", revenue: 50 },
  ];

  it("renders column headers", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );
    for (const col of columns) {
      expect(screen.getByText(col)).toBeInTheDocument();
    }
  });

  it("renders row data", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("100")).toBeInTheDocument();
    expect(screen.getByText("200")).toBeInTheDocument();
  });

  it("renders null values as empty string", () => {
    const rowsWithNull = [{ id: 1, name: null, revenue: undefined }];
    render(
      <DataTableBlock
        label="Query results"
        columns={columns}
        rows={rowsWithNull as unknown as Record<string, unknown>[]}
      />
    );
    expect(screen.getByText("1")).toBeInTheDocument();
  });

  it("shows pagination when rows exceed smallest page size option", () => {
    const manyRows = Array.from({ length: 10 }, (_, i) => ({
      id: i,
      name: `Row ${i}`,
    }));
    render(
      <DataTableBlock
        label="Query results"
        columns={["id", "name"]}
        rows={manyRows}
      />
    );

    expect(screen.getByTestId("table-pagination")).toBeInTheDocument();
  });

  it("navigates to next page", () => {
    const manyRows = Array.from({ length: 75 }, (_, i) => ({
      id: i,
      name: `Row ${i}`,
    }));
    render(
      <DataTableBlock
        label="Query results"
        columns={["id", "name"]}
        rows={manyRows}
      />
    );

    const nextButton = screen.getByLabelText("Go to next page");
    fireEvent.click(nextButton);

    expect(screen.getByText("Row 10")).toBeInTheDocument();
    expect(screen.getByText("Row 19")).toBeInTheDocument();
    expect(screen.queryByText("Row 0")).not.toBeInTheDocument();
  });

  it("does not show pagination when under smallest page size option", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );
    expect(screen.queryByTestId("table-pagination")).not.toBeInTheDocument();
  });

  it("hides search bar when rows are empty", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={[]} />
    );
    expect(screen.queryByTestId("table-search")).not.toBeVisible();
  });

  it("renders empty table when no rows", () => {
    const { container } = render(
      <DataTableBlock label="Query results" columns={columns} rows={[]} />
    );
    expect(screen.getByText("id")).toBeInTheDocument();
    const tbody = container.querySelector("tbody");
    expect(tbody?.children).toHaveLength(0);
  });

  // ── Sorting ──────────────────────────────────────────────────────────

  it("sorts numeric column ascending then descending on header click", () => {
    const { container } = render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );

    fireEvent.click(screen.getByText("revenue"));

    const tbody = container.querySelector("tbody")!;
    const cellsAfterAsc = within(tbody)
      .getAllByRole("row")
      .map((r) => within(r).getAllByRole("cell")[2].textContent);
    expect(cellsAfterAsc).toEqual(["50", "100", "200"]);

    fireEvent.click(screen.getByText("revenue"));

    const cellsAfterDesc = within(tbody)
      .getAllByRole("row")
      .map((r) => within(r).getAllByRole("cell")[2].textContent);
    expect(cellsAfterDesc).toEqual(["200", "100", "50"]);
  });

  // #1349: a number column's values arrive as decimal strings.
  it("sorts decimal strings by value, negatives and fractions included", () => {
    const { container } = render(
      <DataTableBlock
        label="Query results"
        columns={["amount"]}
        rows={[
          { amount: "1.5" },
          { amount: "-10" },
          { amount: "1.25" },
          { amount: "-5" },
          { amount: "10" },
        ]}
      />
    );
    fireEvent.click(screen.getByText("amount"));
    const cells = within(container.querySelector("tbody")!)
      .getAllByRole("row")
      .map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(cells).toEqual(["-10", "-5", "1.25", "1.5", "10"]);
  });

  it("sorts a column mixing numbers and text in one consistent order", () => {
    const { container } = render(
      <DataTableBlock
        label="Query results"
        columns={["code"]}
        rows={[{ code: "abc" }, { code: "10" }, { code: "9" }, { code: "B2" }]}
      />
    );
    fireEvent.click(screen.getByText("code"));
    const cells = within(container.querySelector("tbody")!)
      .getAllByRole("row")
      .map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(cells).toEqual(["9", "10", "abc", "B2"]);
  });

  it("sorts string column alphabetically", () => {
    const { container } = render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );

    fireEvent.click(screen.getByText("name"));

    const tbody = container.querySelector("tbody")!;
    const names = within(tbody)
      .getAllByRole("row")
      .map((r) => within(r).getAllByRole("cell")[1].textContent);
    expect(names).toEqual(["Alice", "Bob", "Charlie"]);
  });

  // ── Search ───────────────────────────────────────────────────────────

  it("renders a search input", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );
    expect(screen.getByTestId("table-search")).toBeInTheDocument();
  });

  it("filters rows by search term", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );

    const input = screen.getByTestId("table-search").querySelector("input")!;
    fireEvent.change(input, { target: { value: "ali" } });

    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.queryByText("Bob")).not.toBeInTheDocument();
    expect(screen.queryByText("Charlie")).not.toBeInTheDocument();
  });

  it("filters by numeric value via coercion", () => {
    render(
      <DataTableBlock label="Query results" columns={columns} rows={rows} />
    );

    const input = screen.getByTestId("table-search").querySelector("input")!;
    fireEvent.change(input, { target: { value: "200" } });

    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText("Alice")).not.toBeInTheDocument();
  });

  it("resets page to 0 when searching", () => {
    const manyRows = Array.from({ length: 75 }, (_, i) => ({
      id: i,
      name: `Row ${i}`,
    }));
    render(
      <DataTableBlock
        label="Query results"
        columns={["id", "name"]}
        rows={manyRows}
      />
    );

    // Go to page 2
    fireEvent.click(screen.getByLabelText("Go to next page"));
    expect(screen.queryByText("Row 0")).not.toBeInTheDocument();

    // Search resets to page 0
    const input = screen.getByTestId("table-search").querySelector("input")!;
    fireEvent.change(input, { target: { value: "Row 1" } });

    expect(screen.getByText("Row 1")).toBeInTheDocument();
  });
});

// #794: a named table with a named search and sort state.
describe("DataTableBlock accessibility (#794)", () => {
  const cols = ["name", "age"];
  const data = [
    { name: "Alice", age: 30 },
    { name: "Bob", age: 25 },
  ];

  it("is named by its label, and so is its search", () => {
    render(<DataTableBlock label="Query results" columns={cols} rows={data} />);
    expect(
      screen.getByRole("table", { name: "Query results" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Search Query results" })
    ).toBeInTheDocument();
  });

  it("reports aria-sort on the sorted header", async () => {
    render(<DataTableBlock label="Query results" columns={cols} rows={data} />);
    await userEvent.click(screen.getByRole("button", { name: "age" }));
    expect(screen.getAllByRole("columnheader")[1]).toHaveAttribute(
      "aria-sort",
      "ascending"
    );
    expect(screen.getAllByRole("columnheader")[0]).not.toHaveAttribute(
      "aria-sort"
    );
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <DataTableBlock label="Query results" columns={cols} rows={data} />
    );
    await expectNoAxeViolations(container);
  });
});

// #796: a server-paged table. The rows are the current page, the parent owns
// the page, and there is no client search or sort over a partial result.
describe("DataTableBlock paging mode (#796)", () => {
  const columns = ["id", "name"];
  const page = [
    { id: 11, name: "K" },
    { id: 12, name: "L" },
  ];
  const paging = (over: Record<string, unknown> = {}) => ({
    total: 1234,
    page: 1,
    rowsPerPage: 10,
    onPageChange: jest.fn(),
    onRowsPerPageChange: jest.fn(),
    ...over,
  });

  it("shows the server total and the given page", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging()}
      />
    );
    expect(screen.getByText("11–20 of 1,234")).toBeInTheDocument();
    expect(screen.getByText("K")).toBeInTheDocument();
  });

  it("asks the parent for the next page and a new page size", async () => {
    const user = userEvent.setup();
    const p = paging();
    render(
      <DataTableBlock label="Data" columns={columns} rows={page} paging={p} />
    );
    await user.click(screen.getByRole("button", { name: /next page/i }));
    expect(p.onPageChange).toHaveBeenCalledWith(2);

    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "25" }));
    expect(p.onRowsPerPageChange).toHaveBeenCalledWith(25);
  });

  // #796 adversarial F1: the end of a 100,001-row result was ~1,000 Next
  // clicks away; paged mode offers first and last page.
  it("offers first and last page, and jumps to the last", async () => {
    const user = userEvent.setup();
    const p = paging({ total: 100_001, page: 0, rowsPerPage: 10 });
    render(
      <DataTableBlock label="Data" columns={columns} rows={page} paging={p} />
    );
    expect(screen.getByRole("button", { name: /first page/i })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /last page/i }));
    expect(p.onPageChange).toHaveBeenCalledWith(10_000);
  });

  it("renders no search box and no sort controls", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging()}
      />
    );
    expect(screen.queryByTestId("table-search")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "name" })
    ).not.toBeInTheDocument();
    for (const header of screen.getAllByRole("columnheader")) {
      expect(header).not.toHaveAttribute("aria-sort");
    }
  });

  it("marks the table busy while a page loads", () => {
    const { rerender } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ loading: true })}
      />
    );
    expect(screen.getByRole("table", { name: "Data" })).toHaveAttribute(
      "aria-busy",
      "true"
    );
    rerender(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging()}
      />
    );
    expect(screen.getByRole("table", { name: "Data" })).not.toHaveAttribute(
      "aria-busy"
    );
  });

  // #1267: past the saved rows a page is reached only by Next.
  it("reads 'of at least' when the total is a lower bound", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ total: 150_000, totalIsLowerBound: true })}
      />
    );
    expect(screen.getByText("11–20 of at least 150,000")).toBeInTheDocument();
  });

  // #1267 adversarial walk: past the saved rows pages are reached only by
  // Next, so the furthest a jump can go is the last saved page. Row 100,001
  // was otherwise 1,000 Next clicks away.
  it("jumps to the last saved page when the final page lies past them", async () => {
    const user = userEvent.setup();
    const p = paging({ total: 1234, page: 0, sequentialFrom: 50 });
    const { container } = render(
      <DataTableBlock label="Data" columns={columns} rows={page} paging={p} />
    );
    expect(
      screen.queryByRole("button", { name: "Go to last page" })
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Go to last saved page" })
    );
    expect(p.onPageChange).toHaveBeenCalledWith(49);
    await expectNoAxeViolations(container);
  });

  it("disables Last saved page on or past it", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ total: 1234, page: 49, sequentialFrom: 50 })}
      />
    );
    expect(
      screen.getByRole("button", { name: "Go to last saved page" })
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /next page/i })).toBeEnabled();
  });

  it("keeps Last when every page can be jumped to", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ total: 1234, sequentialFrom: 200 })}
      />
    );
    expect(screen.getByRole("button", { name: /last page/i })).toBeEnabled();
  });

  it("disables Next when the parent says there is no next page", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ hasNext: false })}
      />
    );
    expect(screen.getByRole("button", { name: /next page/i })).toBeDisabled();
  });

  it("enables Next past a lower-bound total when the parent has a next page", async () => {
    const user = userEvent.setup();
    const p = paging({
      total: 20,
      page: 1,
      rowsPerPage: 10,
      totalIsLowerBound: true,
      hasNext: true,
    });
    render(
      <DataTableBlock label="Data" columns={columns} rows={page} paging={p} />
    );
    await user.click(screen.getByRole("button", { name: /next page/i }));
    expect(p.onPageChange).toHaveBeenCalledWith(2);
  });

  it("has no axe violations with a lower-bound total and no Last", async () => {
    const { container } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging({ totalIsLowerBound: true, sequentialFrom: 1 })}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("keeps client search and sort without paging", () => {
    render(<DataTableBlock label="Data" columns={columns} rows={page} />);
    expect(screen.getByTestId("table-search")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "name" })).toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={paging()}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// #1305: a paged table searches and sorts its whole result on the server.
describe("DataTableBlock server search and sort (#1305)", () => {
  const columns = ["id", "name"];
  const page = [
    { id: 1, name: "Acme" },
    { id: 2, name: "Beta" },
  ];
  const base = (over: Record<string, unknown> = {}) => ({
    total: 250,
    page: 0,
    rowsPerPage: 100,
    onPageChange: jest.fn(),
    onRowsPerPageChange: jest.fn(),
    ...over,
  });

  it("searches through the parent and shows the page as given", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const { container } = render(
      <DataTableBlock
        label="Query results"
        columns={columns}
        rows={page}
        paging={base({ search: { value: "", onChange } })}
      />
    );
    const box = screen.getByRole("textbox", { name: "Search Query results" });
    await user.type(box, "z");
    expect(onChange).toHaveBeenLastCalledWith("z");
    // The rows aren't filtered here: the server's page is shown.
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.getByTestId("table-pagination")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("cycles a column's sort ascending, descending, then off", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const sort = (column: string | null, direction: "asc" | "desc") => ({
      column,
      direction,
      onChange,
    });
    const { rerender, container } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base({ sort: sort(null, "asc") })}
      />
    );
    const header = () => screen.getByRole("columnheader", { name: /name/ });
    expect(header()).not.toHaveAttribute("aria-sort");
    await user.click(screen.getByRole("button", { name: /name/ }));
    expect(onChange).toHaveBeenLastCalledWith("name", "asc");

    rerender(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base({ sort: sort("name", "asc") })}
      />
    );
    expect(header()).toHaveAttribute("aria-sort", "ascending");
    await user.click(screen.getByRole("button", { name: /name/ }));
    expect(onChange).toHaveBeenLastCalledWith("name", "desc");

    rerender(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base({ sort: sort("name", "desc") })}
      />
    );
    expect(header()).toHaveAttribute("aria-sort", "descending");
    await user.click(screen.getByRole("button", { name: /name/ }));
    expect(onChange).toHaveBeenLastCalledWith(null, "asc");
    await expectNoAxeViolations(container);
  });

  it("says when nothing matches, and hides the pager", async () => {
    const { container } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={[]}
        paging={base({
          total: 0,
          search: { value: "zzz", onChange: jest.fn() },
        })}
      />
    );
    expect(screen.getByText("No rows match your search.")).toBeInTheDocument();
    expect(screen.queryByTestId("table-pagination")).toBeNull();
    // The search stays, so it can be changed or cleared.
    expect(screen.getByRole("textbox", { name: "Search Data" })).toHaveValue(
      "zzz"
    );
    await expectNoAxeViolations(container);
  });

  it("announces the matches once a search's page arrives, once", () => {
    const search = (value: string) => ({ value, onChange: jest.fn() });
    const view = (over: Record<string, unknown>) => (
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base(over)}
      />
    );
    const { rerender } = render(view({ search: search("") }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("");

    // Loading the search: nothing yet.
    rerender(view({ search: search("ac"), loading: true }));
    expect(status).toHaveTextContent("");
    rerender(view({ search: search("ac"), total: 42 }));
    expect(status).toHaveTextContent("42 rows match");
    // Paging on doesn't announce it again.
    rerender(view({ search: search("ac"), total: 42, page: 1 }));
    expect(status).toHaveTextContent("42 rows match");
    expect(screen.getAllByRole("status")).toHaveLength(1);

    rerender(
      view({
        search: search("a"),
        total: 120_000,
        totalIsLowerBound: true,
      })
    );
    expect(status).toHaveTextContent("At least 120,000 rows match");
    rerender(view({ search: search("acme"), total: 1 }));
    expect(status).toHaveTextContent("1 row matches");
  });

  it("announces a sort", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base({ sort: { column: null, direction: "asc", onChange } })}
      />
    );
    rerender(
      <DataTableBlock
        label="Data"
        columns={columns}
        rows={page}
        paging={base({ sort: { column: "name", direction: "desc", onChange } })}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sorted by name, descending"
    );
  });
});

describe("DataTableBlock paging count (#1305)", () => {
  it("counts an exact total shorter than a page as it is", () => {
    render(
      <DataTableBlock
        label="Data"
        columns={["id"]}
        rows={[{ id: 1 }]}
        paging={{
          total: 42,
          page: 0,
          rowsPerPage: 100,
          onPageChange: jest.fn(),
          onRowsPerPageChange: jest.fn(),
        }}
      />
    );
    expect(screen.getByText("1–42 of 42")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /next page/i })).toBeDisabled();
  });
});

// #1305 code review: the status line speaks for the search the page answers,
// not the text still being typed.
describe("DataTableBlock announces the applied search (#1305)", () => {
  const view = (value: string, applied: string, total: number) => (
    <DataTableBlock
      label="Data"
      columns={["id"]}
      rows={total ? [{ id: 1 }] : []}
      paging={{
        total,
        page: 0,
        rowsPerPage: 100,
        onPageChange: jest.fn(),
        onRowsPerPageChange: jest.fn(),
        search: { value, applied, onChange: jest.fn() },
      }}
    />
  );

  it("waits for the typed search's page before announcing it", () => {
    const { rerender } = render(view("", "", 40));
    const status = screen.getByRole("status");
    rerender(view("acme", "acme", 12));
    expect(status).toHaveTextContent("12 rows match");
    // Typed on, not yet asked for: the page still answers "acme".
    rerender(view("acme co", "acme", 12));
    expect(status).toHaveTextContent("12 rows match");
    rerender(view("acme co", "acme co", 3));
    expect(status).toHaveTextContent("3 rows match");
  });

  it("keeps the no-match row to the search that matched nothing", () => {
    const { rerender } = render(view("zzz", "zzz", 0));
    expect(screen.getByText("No rows match your search.")).toBeInTheDocument();
    rerender(view("", "", 5));
    expect(screen.queryByText("No rows match your search.")).toBeNull();
    // Typing, while the page shown is still the unsearched one.
    rerender(view("zz", "", 5));
    expect(screen.queryByText("No rows match your search.")).toBeNull();
  });
});

describe("DataTableBlock number columns (#1349)", () => {
  it("shows a unit column's cells with its unit and places, and other cells as returned", async () => {
    const { container } = render(
      <DataTableBlock
        label="Leases"
        columns={["name", "rent", "total"]}
        rows={[{ name: "a", rent: "12.5", total: "15000.00" }]}
        numberDisplays={{
          rent: {
            scale: 2,
            unit: {
              currency: "USD",
              named: { key: "sq ft", label: "sq ft", suffix: "sq ft" },
              label: "USD / sq ft",
            },
          },
        }}
      />
    );
    const cells = screen.getAllByRole("cell");
    expect(cells[1]).toHaveTextContent(/\$12\.50 \/ sq ft/);
    expect(cells[2]).toHaveTextContent("15000.00");
    await expectNoAxeViolations(container);
  });
});
