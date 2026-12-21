import { render, screen, waitFor, expectNoAxeViolations } from "./test-utils";
import type { DisplayZone } from "@portalai/core/utils";

import { EntityRecordFieldValue } from "../components/EntityRecordFieldValue.component";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

describe("EntityRecordFieldValue", () => {
  // #1407: a standalone instant shows its zone inline; a date never moves.
  it("renders a datetime in the given zone with the zone", () => {
    render(
      <EntityRecordFieldValue
        zone={NY}
        value="2025-12-15T19:30:00.000+00:00"
        type="datetime"
      />
    );
    expect(screen.getByText("15 Dec 2025, 14:30 EST")).toBeInTheDocument();
  });

  it("reads a zoneless datetime as UTC, as the API does", () => {
    render(
      <EntityRecordFieldValue
        zone={NY}
        value="2025-06-15T10:00"
        type="datetime"
      />
    );
    expect(screen.getByText("15 Jun 2025, 06:00 EDT")).toBeInTheDocument();
  });

  it("renders a date as written, ignoring the column's canonicalFormat", () => {
    render(
      <EntityRecordFieldValue
        zone={NY}
        value="2025-01-01"
        type="date"
        canonicalFormat="dd/MM/yyyy"
      />
    );
    expect(screen.getByText("01 Jan 2025")).toBeInTheDocument();
  });

  it("renders null as a muted dash", () => {
    render(<EntityRecordFieldValue zone={NY} value={null} type="string" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("renders undefined as a muted dash", () => {
    render(
      <EntityRecordFieldValue zone={NY} value={undefined} type="string" />
    );
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("renders a string value as typography", () => {
    render(<EntityRecordFieldValue zone={NY} value="hello" type="string" />);
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("renders a boolean value formatted", () => {
    render(<EntityRecordFieldValue zone={NY} value={true} type="boolean" />);
    expect(screen.getByText("Yes")).toBeInTheDocument();
  });

  it("renders a number value formatted", () => {
    render(<EntityRecordFieldValue zone={NY} value={1234} type="number" />);
    expect(screen.getByText("1,234")).toBeInTheDocument();
  });

  it("renders a json object as a <pre> code block", () => {
    const { container } = render(
      <EntityRecordFieldValue
        zone={NY}
        value={{ id: 1, name: "Alice" }}
        type="json"
      />
    );
    const pre = container.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(pre!.textContent).toContain('"name": "Alice"');
  });

  it("renders an array as a <pre> code block", () => {
    const { container } = render(
      <EntityRecordFieldValue zone={NY} value={["a", "b", "c"]} type="array" />
    );
    const pre = container.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(pre!.textContent).toContain('"a"');
  });

  it("json <pre> block shows pretty-printed JSON with indentation", () => {
    const { container } = render(
      <EntityRecordFieldValue zone={NY} value={{ x: 1 }} type="json" />
    );
    expect(container.querySelector("pre")!.textContent).toBe(
      JSON.stringify({ x: 1 }, null, 2)
    );
  });

  it("renders a reference-array as a <pre> code block", () => {
    const { container } = render(
      <EntityRecordFieldValue
        zone={NY}
        value={["id-1", "id-2"]}
        type="reference-array"
      />
    );
    const pre = container.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(pre!.textContent).toContain('"id-1"');
  });

  it("has no axe violations for scalar and code-block values", async () => {
    const { container } = render(
      <>
        <EntityRecordFieldValue zone={NY} value={null} type="string" />
        <EntityRecordFieldValue zone={NY} value="hello" type="string" />
        <EntityRecordFieldValue
          zone={NY}
          value={{ id: 1, name: "Alice" }}
          type="json"
        />
      </>
    );
    await expectNoAxeViolations(container);
  });

  it("highlights a json value like other read-only code, with a copy button (#1220)", async () => {
    const { container } = render(
      <EntityRecordFieldValue
        zone={NY}
        value={{ a: 1, tags: ["x"] }}
        type="json"
        label="meta value"
      />
    );
    const pre = container.querySelector("pre[data-code-block]")!;
    await waitFor(() =>
      expect(pre.querySelector(".hljs-number")).toHaveTextContent("1")
    );
    expect(pre.querySelector(".hljs-attr")).toHaveTextContent('"a"');
    expect(
      screen.getByRole("button", { name: "Copy code" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("highlights an array value too", async () => {
    const { container } = render(
      <EntityRecordFieldValue zone={NY} value={["vip", "west"]} type="array" />
    );
    await waitFor(() =>
      expect(
        container.querySelectorAll("pre[data-code-block] .hljs-string")
      ).toHaveLength(2)
    );
  });
});
