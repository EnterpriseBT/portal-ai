/**
 * #1138: a portal text block renders through `Markdown` (real react-markdown
 * here; `ContentBlockRenderer.test.tsx` mocks it for its dispatch cases), and
 * the caller's `headingBase` reaches it.
 */
import React from "react";
import { render, screen } from "@testing-library/react";

const { ContentBlockRenderer } = await import("../../ui/ContentBlockRenderer");

describe("ContentBlockRenderer text blocks (#1138)", () => {
  it("renders a text block through Markdown, its # as an h2", () => {
    const { container } = render(
      <ContentBlockRenderer
        block={{ type: "text", content: "# Answer\n\nBody." }}
      />
    );
    expect(container.querySelector("[data-markdown]")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Answer" }).tagName).toBe("H2");
  });

  it("starts headings at the caller's headingBase", () => {
    render(
      <ContentBlockRenderer
        block={{ type: "text", content: "# Answer" }}
        headingBase={3}
      />
    );
    expect(screen.getByRole("heading", { name: "Answer" }).tagName).toBe("H3");
  });
});
