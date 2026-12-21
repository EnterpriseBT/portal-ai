import { DataTable } from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";

import { expectNoAxeViolations, render, screen } from "./test-utils";
import { timeColumn } from "../utils/time-column.util";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };
const FALLBACK: DisplayZone = { timeZone: "UTC", fallback: true };
const AT = Date.UTC(2026, 6, 8, 20, 34); // 16:34 in New York (EDT)

const renderTable = (zone: DisplayZone, value: unknown, empty?: string) =>
  render(
    <DataTable
      label="Times"
      columns={[timeColumn("at", "When", zone, { empty })]}
      rows={[{ at: value }]}
    />
  );

describe("timeColumn (#1407)", () => {
  it("names the zone once, in the header, by a name DST doesn't change", () => {
    renderTable(NY, AT);
    expect(
      screen.getByRole("columnheader", { name: /^When \(America\/New_York\)/ })
    ).toBeInTheDocument();
  });

  it("labels a fallback zone UTC", () => {
    renderTable(FALLBACK, AT);
    expect(
      screen.getByRole("columnheader", { name: /^When \(UTC\)/ })
    ).toBeInTheDocument();
  });

  it("shows each cell as the bare time in the zone", () => {
    renderTable(NY, AT);
    expect(screen.getByText("08 Jul 2026, 16:34")).toBeInTheDocument();
  });

  it("reads an epoch carried as a numeric string", () => {
    renderTable(NY, String(AT));
    expect(screen.getByText("08 Jul 2026, 16:34")).toBeInTheDocument();
  });

  it("shows the empty text for a missing time", () => {
    renderTable(NY, null, "—");
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = renderTable(NY, AT);
    await expectNoAxeViolations(container);
  });
});
