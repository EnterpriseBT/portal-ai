import { jest } from "@jest/globals";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ToolpackMetadataModalUI } =
  await import("../components/ToolpackMetadataModal.component");

const fixturePack = {
  id: "builtin:data_query",
  kind: "builtin" as const,
  slug: "data_query",
  name: "Data Query",
  description: "Run SQL queries.",
  iconSlug: "Storage",
  tools: [
    {
      name: "sql_query",
      description: "Execute a SQL query.",
      parameterSchema: {
        type: "object",
        properties: { sql: { type: "string" } },
        required: ["sql"],
      },
      examples: [
        {
          title: "Aggregate orders",
          input: { sql: "SELECT COUNT(*) FROM orders" },
        },
      ],
    },
  ],
};

describe("ToolpackMetadataModalUI", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Case 54
  it("renders pack name, description, and tool sections", () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
      />
    );

    expect(screen.getByText("Data Query")).toBeInTheDocument();
    expect(screen.getByText("Run SQL queries.")).toBeInTheDocument();
    expect(screen.getByText("sql_query")).toBeInTheDocument();
    expect(screen.getByText("Execute a SQL query.")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  // Case 55
  it("renders the parameterSchema as JSON text", () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
      />
    );

    const schemaBlock = screen.getByTestId("toolpack-tool-schema");
    expect(schemaBlock.textContent).toContain('"type": "object"');
    expect(schemaBlock.textContent).toContain('"sql"');
  });

  // Case 56
  it("renders examples when present", () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
      />
    );

    expect(screen.getByText("Aggregate orders")).toBeInTheDocument();
  });

  // Case 57
  it("renders a placeholder when a tool has no examples", () => {
    const noExamples = {
      ...fixturePack,
      tools: [
        {
          ...fixturePack.tools[0],
          examples: undefined,
        },
      ],
    };
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={noExamples}
        open
        onClose={jest.fn()}
      />
    );

    expect(screen.getByText("No examples provided.")).toBeInTheDocument();
  });

  // ── Unentitled notice (#284) ──────────────────────────────────────
  //
  // A badged row must not dead-end in a modal that reads as fully
  // available: the modal states the limit and offers the upgrade path.
  // The tool list still renders — it documents what the pack does.

  it("states the plan limit and offers the upgrade path when entitled is false", () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
        entitled={false}
      />
    );
    expect(screen.getByText(/isn't included in your plan/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View plans" })).toHaveAttribute(
      "href",
      "/settings?tab=billing"
    );
    // Still documents the pack's tools.
    expect(screen.getByText("sql_query")).toBeInTheDocument();
  });

  it("renders no plan notice when entitled is omitted or true", () => {
    const { unmount } = render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
      />
    );
    expect(
      screen.queryByText(/isn't included in your plan/)
    ).not.toBeInTheDocument();
    unmount();

    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={fixturePack}
        open
        onClose={jest.fn()}
        entitled
      />
    );
    expect(
      screen.queryByText(/isn't included in your plan/)
    ).not.toBeInTheDocument();
  });

  it("does not render content when toolpack is null", () => {
    render(
      <ToolpackMetadataModalUI
        zone={NY}
        toolpack={null}
        open={false}
        onClose={jest.fn()}
      />
    );
    expect(screen.queryByText("Data Query")).not.toBeInTheDocument();
  });
});
