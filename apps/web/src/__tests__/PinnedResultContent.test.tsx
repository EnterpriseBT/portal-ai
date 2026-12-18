/**
 * #1081: a pin's content, shared by its detail page and its dashboard tile so
 * both render it the same way: the pin's block over its live data, or the
 * notice saying why it has none.
 */
const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { registerBlockRenderer } = await import("@portalai/core");
const { PinnedResultContentUI } =
  await import("../components/PinnedResultContent.component");

const textPin = {
  id: "pin-text",
  type: "text" as const,
  // A text pin stores its markdown as a string (portal-result-pin.service).
  content: "Revenue grew **12%** last quarter." as unknown as Record<
    string,
    unknown
  >,
  created: 1_000,
};

const chartPin = {
  id: "pin-chart",
  type: "d3" as const,
  content: { program: "api.svg;", pipeline: { sql: "SELECT 1" } },
  created: 424_242,
};

beforeAll(() => {
  registerBlockRenderer("d3", (block, ctx) => (
    <div data-testid="chart-stub">
      {ctx?.blockRef?.kind === "pin"
        ? `${ctx.blockRef.portalResultId}:${ctx.dataUpdatedAt}:${JSON.stringify(
            (block.content as { rows?: unknown }).rows
          )}`
        : "no-pin-ref"}
    </div>
  ));
});

describe("PinnedResultContentUI", () => {
  // #1138: a tile under a section's h2 starts its answer's headings at h3.
  it("passes a heading base to the pin's block", () => {
    registerBlockRenderer("heading-probe", (_block, ctx) => (
      <div data-testid="heading-base">{String(ctx?.headingBase)}</div>
    ));
    render(
      <PinnedResultContentUI
        result={{ ...chartPin, type: "heading-probe" as never }}
        headingBase={3}
      />
    );
    expect(screen.getByTestId("heading-base")).toHaveTextContent("3");
  });

  it("renders a text pin's markdown", async () => {
    const { container } = render(<PinnedResultContentUI result={textPin} />);
    // Jest stubs react-markdown to render its source (jest.config.js).
    expect(screen.getByText(/Revenue grew \*\*12%\*\*/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders a data pin through its renderer with a pin blockRef, over an empty binding", () => {
    render(<PinnedResultContentUI result={chartPin} />);
    expect(screen.getByTestId("chart-stub")).toHaveTextContent(
      "pin-chart:424242:[]"
    );
  });

  it.each([
    ["not-reexecutable", "pinned-not-reexecutable", /re-pin/i],
    ["unavailable", "pinned-data-unavailable", /isn't available/],
    ["access-lost", "pinned-definer-access-lost", /access this pin's data/],
    ["group-deleted", "pinned-definer-group-deleted", /group this pin's data/],
  ] as const)(
    "shows the %s notice in place of the block",
    async (refusal, testId, text) => {
      const { container } = render(
        <PinnedResultContentUI result={chartPin} dataRefusal={refusal} />
      );
      expect(screen.getByTestId(testId)).toHaveTextContent(text);
      expect(screen.queryByTestId("chart-stub")).not.toBeInTheDocument();
      await expectNoAxeViolations(container);
    }
  );

  it("words access-lost in the server's message when it has one", () => {
    render(
      <PinnedResultContentUI
        result={chartPin}
        dataRefusal="access-lost"
        dataRefusalMessage="You no longer have access to the data behind this pin."
      />
    );
    expect(screen.getByTestId("pinned-definer-access-lost")).toHaveTextContent(
      "You no longer have access to the data behind this pin."
    );
  });

  it("words unavailable in the server's message, which chose what it may say", () => {
    // #1248: a reader of an each-viewer pin with no view of its data.
    render(
      <PinnedResultContentUI
        result={chartPin}
        dataRefusal="unavailable"
        dataRefusalMessage="You can't read any source of this pin's data."
      />
    );
    expect(screen.getByTestId("pinned-data-unavailable")).toHaveTextContent(
      "You can't read any source of this pin's data."
    );
  });

  it("falls back to the built-in text for unavailable without a message", () => {
    render(
      <PinnedResultContentUI result={chartPin} dataRefusal="unavailable" />
    );
    expect(screen.getByTestId("pinned-data-unavailable")).toHaveTextContent(
      "This pin's data isn't available."
    );
  });

  it("uses only the built-in text for the other refusals", () => {
    render(
      <PinnedResultContentUI
        result={chartPin}
        dataRefusal="group-deleted"
        dataRefusalMessage="Something the server said"
      />
    );
    expect(screen.queryByText("Something the server said")).toBeNull();
  });
});
