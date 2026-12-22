import type React from "react";
import { render, screen } from "@testing-library/react";
import { MutationResultBlock } from "../../ui/MutationResultBlock";
import type { MutationResultContentBlock } from "../../contracts/portal.contract.js";
import { expectNoAxeViolations } from "../axe.util";

describe("MutationResultBlock", () => {
  describe("Single variant", () => {
    it("renders '{Operation} {entity}' with no summary", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "created",
        entity: "record",
        item: { entityId: "r-1" },
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("Created")).toBeInTheDocument();
      expect(screen.getByText("record")).toBeInTheDocument();
      expect(screen.queryByText(/\(.*\)/)).not.toBeInTheDocument();
    });

    it("renders the item's summary in parentheses when present", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "created",
        entity: "record",
        item: { entityId: "r-1", summary: { sourceId: "abc-123" } },
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("Created")).toBeInTheDocument();
      expect(screen.getByText("record")).toBeInTheDocument();
      expect(screen.getByText(/sourceId: abc-123/)).toBeInTheDocument();
    });

    it("renders a field → value summary as readable pairs, not [object Object]", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "updated",
        entity: "record",
        item: {
          entityId: "r-1",
          summary: { fields: ["rent"], stored: { rent: "10.00", note: null } },
        },
      };
      render(<MutationResultBlock content={content} />);

      expect(
        screen.getByText(/fields: rent · stored: rent = 10\.00, note = empty/)
      ).toBeInTheDocument();
      expect(screen.queryByText(/object Object/)).not.toBeInTheDocument();
    });

    it("renders each operation label correctly", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "deleted",
        entity: "field mapping",
        item: { entityId: "fm-1" },
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("Deleted")).toBeInTheDocument();
      expect(screen.getByText("field mapping")).toBeInTheDocument();
    });
  });

  describe("Bulk variant", () => {
    it("renders '{Operation} {count} {entity}s' for plain bulk result", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "created",
        entity: "record",
        count: 5,
        items: [
          { entityId: "r-1" },
          { entityId: "r-2" },
          { entityId: "r-3" },
          { entityId: "r-4" },
          { entityId: "r-5" },
        ],
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("Created")).toBeInTheDocument();
      expect(screen.getByText("5 records")).toBeInTheDocument();
    });

    it("renders 'Deleted 3 field mappings' for bulk delete", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "deleted",
        entity: "field mapping",
        count: 3,
        items: [
          { entityId: "fm-1" },
          { entityId: "fm-2" },
          { entityId: "fm-3" },
        ],
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("Deleted")).toBeInTheDocument();
      expect(screen.getByText("3 field mappings")).toBeInTheDocument();
    });

    it("does not render per-item summaries inline for bulk results", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "created",
        entity: "record",
        count: 2,
        items: [
          { entityId: "r-1", summary: { sourceId: "a" } },
          { entityId: "r-2", summary: { sourceId: "b" } },
        ],
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("2 records")).toBeInTheDocument();
      expect(screen.queryByText(/sourceId/)).not.toBeInTheDocument();
    });

    it("pluralizes entities that already end in 's' without double-pluralizing", () => {
      const content: MutationResultContentBlock = {
        type: "mutation-result",
        operation: "updated",
        entity: "records",
        count: 4,
        items: [
          { entityId: "r-1" },
          { entityId: "r-2" },
          { entityId: "r-3" },
          { entityId: "r-4" },
        ],
      };
      render(<MutationResultBlock content={content} />);

      expect(screen.getByText("4 records")).toBeInTheDocument();
    });
  });
  it("has no axe violations", async () => {
    const { container } = render(
      <MutationResultBlock
        content={{
          type: "mutation-result",
          operation: "created",
          entity: "record",
          item: { entityId: "r-1", summary: { sourceId: "abc-123" } },
        }}
      />
    );
    await expectNoAxeViolations(container);
  });

  // ── #1156: relationships, links, no-change and refused items ─────────

  describe("control-plane cards (#1156)", () => {
    const TestLink = ({
      href,
      children,
      ...rest
    }: {
      href: string;
      children: React.ReactNode;
    }) => (
      <a href={href} data-testlink="" {...rest}>
        {children}
      </a>
    );
    const hrefFor = (ref: { type: string; id: string }) =>
      ref.type === "curated_view"
        ? `/views/${ref.id}`
        : ref.type === "station"
          ? `/stations/${ref.id}`
          : null;

    const attach: MutationResultContentBlock = {
      type: "mutation-result",
      operation: "attached",
      entity: "curated view",
      count: 2,
      items: [
        {
          entityId: "v-1",
          label: "Top customers",
          ref: { type: "curated_view", id: "v-1" },
        },
        { entityId: "v-2", label: "Churn", ref: { type: "pin", id: "v-2" } },
      ],
      target: {
        entity: "station",
        label: "Sales",
        ref: { type: "station", id: "s-1" },
      },
    };

    it("reads verb, subject, preposition and target", () => {
      render(
        <MutationResultBlock
          content={attach}
          linkComponent={TestLink}
          hrefFor={hrefFor}
        />
      );
      expect(screen.getByText("Attached")).toBeInTheDocument();
      expect(screen.getByText("2 curated views")).toBeInTheDocument();
      expect(screen.getByText("to")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Sales" })).toHaveAttribute(
        "href",
        "/stations/s-1"
      );
    });

    it.each([
      ["detached", "from"],
      ["shared", "with"],
      ["revoked", "from"],
      ["assigned", "to"],
      ["unassigned", "from"],
      ["set", "for"],
    ] as const)("%s reads its preposition %s", (operation, preposition) => {
      render(
        <MutationResultBlock
          content={{
            type: "mutation-result",
            operation,
            entity: "role",
            item: { entityId: "r-1", label: "Editor" },
            target: { entity: "member", label: "alice@example.com" },
          }}
        />
      );
      expect(screen.getByText(preposition)).toBeInTheDocument();
      expect(screen.getByText("member alice@example.com")).toBeInTheDocument();
    });

    it("names a single labelled item", () => {
      render(
        <MutationResultBlock
          content={{
            type: "mutation-result",
            operation: "created",
            entity: "role",
            item: { entityId: "r-1", label: "Editor" },
          }}
        />
      );
      expect(screen.getByText("role Editor")).toBeInTheDocument();
    });

    it("links only items whose ref has a page", () => {
      render(
        <MutationResultBlock
          content={attach}
          linkComponent={TestLink}
          hrefFor={hrefFor}
        />
      );
      expect(
        screen.getByRole("link", { name: "Top customers" })
      ).toHaveAttribute("href", "/views/v-1");
      expect(
        screen.queryByRole("link", { name: "Churn" })
      ).not.toBeInTheDocument();
      expect(screen.getByText("Churn")).toBeInTheDocument();
    });

    it("renders plain text everywhere without a link component", () => {
      render(<MutationResultBlock content={attach} hrefFor={hrefFor} />);
      expect(screen.queryAllByRole("link")).toHaveLength(0);
      expect(screen.getByText("Top customers")).toBeInTheDocument();
      expect(screen.getByText("station Sales")).toBeInTheDocument();
    });

    it("says how many more when items are capped", () => {
      render(<MutationResultBlock content={{ ...attach, count: 60 }} />);
      expect(screen.getByText("60 curated views")).toBeInTheDocument();
      expect(screen.getByText("and 58 more")).toBeInTheDocument();
    });

    it("lists no-change and refused items with their reasons", () => {
      render(
        <MutationResultBlock
          content={{
            ...attach,
            unchanged: [{ label: "Pipeline", reason: "already attached" }],
            refused: [
              {
                label: "Forecast",
                code: "TOOL_PERMISSION_DENIED",
                reason: "no access",
              },
            ],
          }}
        />
      );
      expect(screen.getByText("No change")).toBeInTheDocument();
      expect(
        screen.getByText("Pipeline — already attached")
      ).toBeInTheDocument();
      expect(screen.getByText("Not done")).toBeInTheDocument();
      expect(screen.getByText("Forecast — no access")).toBeInTheDocument();
    });

    it("links no-change and refused items that have a page (#1156)", () => {
      render(
        <MutationResultBlock
          content={{
            ...attach,
            unchanged: [
              {
                label: "Pipeline",
                ref: { type: "curated_view", id: "v-9" },
                reason: "already attached",
              },
              { label: "Notes", reason: "already attached" },
            ],
            refused: [
              {
                label: "Forecast",
                ref: { type: "station", id: "s-9" },
                code: "TOOL_PERMISSION_DENIED",
                reason: "no access",
              },
            ],
          }}
          linkComponent={TestLink}
          hrefFor={hrefFor}
        />
      );
      expect(screen.getByRole("link", { name: "Pipeline" })).toHaveAttribute(
        "href",
        hrefFor({ type: "curated_view", id: "v-9" })
      );
      expect(screen.getByRole("link", { name: "Forecast" })).toHaveAttribute(
        "href",
        hrefFor({ type: "station", id: "s-9" })
      );
      expect(
        screen.queryByRole("link", { name: "Notes" })
      ).not.toBeInTheDocument();
    });

    it("shows each listed row's summary, such as the tags it gained", () => {
      render(
        <MutationResultBlock
          content={{
            type: "mutation-result",
            operation: "assigned",
            entity: "entity",
            count: 2,
            items: [
              {
                entityId: "e-1",
                label: "Accounts",
                summary: { tags: ["Finance", "Q3"] },
              },
              { entityId: "e-2", label: "Orders", summary: { tags: ["Q3"] } },
            ],
          }}
        />
      );
      expect(screen.getByText("(tags: Finance, Q3)")).toBeInTheDocument();
      expect(screen.getByText("(tags: Q3)")).toBeInTheDocument();
    });

    it("lists no items for an unlabelled bulk result, as before", () => {
      render(
        <MutationResultBlock
          content={{
            type: "mutation-result",
            operation: "updated",
            entity: "record",
            count: 2,
            items: [{ entityId: "r-1" }, { entityId: "r-2" }],
          }}
        />
      );
      expect(screen.getByText("2 records")).toBeInTheDocument();
      expect(screen.queryByRole("list")).not.toBeInTheDocument();
    });

    it("has no axe violations with a target, links, no-change and refused items", async () => {
      const { container } = render(
        <MutationResultBlock
          content={{
            ...attach,
            unchanged: [{ label: "Pipeline", reason: "already attached" }],
            refused: [{ label: "Forecast", code: "X", reason: "no access" }],
          }}
          linkComponent={TestLink}
          hrefFor={hrefFor}
        />
      );
      await expectNoAxeViolations(container);
    });
  });
});
