const { ContentBlockRenderer, hasBlockRenderer } =
  await import("@portalai/core");
const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { registerMutationResultRenderer, mutationRefHref } =
  await import("../utils/mutation-result-renderer.util");

describe("mutationRefHref (#1156)", () => {
  it("maps the types that have a page", () => {
    expect(mutationRefHref({ type: "curated_view", id: "v-1" })).toBe(
      "/views/v-1"
    );
    expect(mutationRefHref({ type: "station", id: "s-1" })).toBe(
      "/stations/s-1"
    );
    expect(mutationRefHref({ type: "connector_entity", id: "e-1" })).toBe(
      "/entities/e-1"
    );
    expect(mutationRefHref({ type: "connector_instance", id: "c-1" })).toBe(
      "/connectors/c-1"
    );
  });

  it("returns null for a type with no page", () => {
    for (const type of ["role", "policy", "group", "tag", "member", "pin"]) {
      expect(mutationRefHref({ type, id: "x" })).toBeNull();
    }
  });
});

describe("registerMutationResultRenderer (#1156)", () => {
  registerMutationResultRenderer();

  const attach = {
    type: "mutation-result",
    operation: "attached",
    entity: "curated view",
    item: {
      entityId: "v-1",
      label: "Top customers",
      ref: { type: "curated_view", id: "v-1" },
    },
    target: {
      entity: "station",
      label: "Sales",
      ref: { type: "station", id: "s-1" },
    },
  };

  it("links a curated view and its station through the router", () => {
    expect(hasBlockRenderer("mutation-result")).toBe(true);
    render(
      <ContentBlockRenderer
        block={{ type: "mutation-result", content: attach } as never}
      />
    );
    expect(screen.getByRole("link", { name: "Top customers" })).toHaveAttribute(
      "href",
      "/views/v-1"
    );
    expect(screen.getByRole("link", { name: "Sales" })).toHaveAttribute(
      "href",
      "/stations/s-1"
    );
  });

  it("still renders a record card saved with more items than the cap", () => {
    const old = {
      type: "mutation-result",
      operation: "created",
      entity: "record",
      count: 80,
      items: Array.from({ length: 80 }, (_, i) => ({ entityId: `r-${i}` })),
    };
    render(
      <ContentBlockRenderer
        block={{ type: "mutation-result", content: old } as never}
      />
    );
    expect(screen.getByText("80 records")).toBeInTheDocument();
  });

  it("renders nothing for content that isn't a mutation result", () => {
    const { container } = render(
      <ContentBlockRenderer
        block={
          {
            type: "mutation-result",
            content: { type: "mutation-result", operation: "moved" },
          } as never
        }
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <ContentBlockRenderer
        block={{ type: "mutation-result", content: attach } as never}
      />
    );
    await expectNoAxeViolations(container);
  });
});
