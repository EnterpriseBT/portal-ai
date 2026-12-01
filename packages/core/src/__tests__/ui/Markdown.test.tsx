/**
 * #1138: `Markdown` renders agent and help prose through themed MUI
 * elements. These run the real `react-markdown` + `remark-gfm` (no mock),
 * so they assert the markup a viewer gets.
 */
import React from "react";
import { render, screen } from "@testing-library/react";

import { expectNoAxeViolations } from "../axe.util";

const { Markdown } = await import("../../ui/Markdown");

const root = (container: HTMLElement) =>
  container.querySelector("[data-markdown]") as HTMLElement;

describe("Markdown (#1138)", () => {
  describe("headings", () => {
    it("demotes # … ###### to h2 … h6, never an h1", () => {
      const { container } = render(
        <Markdown
          source={
            "# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six"
          }
        />
      );
      expect(container.querySelector("h1")).toBeNull();
      const levels = ["One", "Two", "Three", "Four", "Five", "Six"].map(
        (name) => screen.getByRole("heading", { name }).tagName
      );
      expect(levels).toEqual(["H2", "H3", "H4", "H5", "H6", "H6"]);
    });

    it("styles each heading with the theme variant for its rendered level", () => {
      render(<Markdown source={"# One\n\n### Three"} />);
      expect(screen.getByRole("heading", { name: "One" })).toHaveClass(
        "MuiTypography-h2"
      );
      expect(screen.getByRole("heading", { name: "Three" })).toHaveClass(
        "MuiTypography-h4"
      );
    });

    it("starts from headingBase", () => {
      render(<Markdown source={"# One\n\n## Two"} headingBase={3} />);
      expect(screen.getByRole("heading", { name: "One" }).tagName).toBe("H3");
      expect(screen.getByRole("heading", { name: "Two" }).tagName).toBe("H4");
    });
  });

  describe("text", () => {
    it("renders paragraphs as body1, or body2 when compact", () => {
      const { container, unmount } = render(
        <Markdown source={"First.\n\nSecond."} />
      );
      const ps = container.querySelectorAll("p");
      expect(ps).toHaveLength(2);
      ps.forEach((p) => expect(p).toHaveClass("MuiTypography-body1"));
      unmount();
      const compact = render(<Markdown source="Short." density="compact" />);
      expect(compact.container.querySelector("p")).toHaveClass(
        "MuiTypography-body2"
      );
    });

    it("keeps a hard line break", () => {
      const { container } = render(<Markdown source={"one  \ntwo"} />);
      expect(container.querySelector("p br")).not.toBeNull();
    });

    it("renders emphasis, strong and GFM strikethrough", () => {
      const { container } = render(
        <Markdown source="*soft* **loud** ~~gone~~" />
      );
      expect(container.querySelector("em")).toHaveTextContent("soft");
      expect(container.querySelector("strong")).toHaveTextContent("loud");
      expect(container.querySelector("del")).toHaveTextContent("gone");
    });
  });

  it("marks its root with its density and tone for the theme", () => {
    const { container } = render(
      <Markdown source="x" density="compact" tone="example" />
    );
    const el = root(container);
    expect(el).toHaveAttribute("data-density", "compact");
    expect(el).toHaveAttribute("data-tone", "example");
    const plain = render(<Markdown source="x" />);
    expect(root(plain.container)).toHaveAttribute("data-density", "default");
    expect(root(plain.container)).toHaveAttribute("data-tone", "default");
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <Markdown
        source={
          "# Title\n\nSome *soft* and **loud** text.  \nNext line.\n\n## Sub"
        }
      />
    );
    await expectNoAxeViolations(container);
  });
});
