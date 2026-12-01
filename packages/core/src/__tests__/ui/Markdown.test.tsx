/**
 * #1138: `Markdown` renders agent and help prose through themed MUI
 * elements. These run the real `react-markdown` + `remark-gfm` (no mock),
 * so they assert the markup a viewer gets.
 */
import React from "react";
import { render, screen, within } from "@testing-library/react";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import { expectNoAxeViolations } from "../axe.util";

const { Markdown, registerMarkdownCodeRenderer, hasMarkdownCodeRenderer } =
  await import("../../ui/Markdown");
const { MARKDOWN_ALL_ELEMENTS } =
  await import("../../stories/markdown-fixtures");
const { ThemeProvider, THEME_MAP } = await import("../../ui/ThemeProvider");

/**
 * Every element `Markdown` can emit for CommonMark + GFM, and how the theme
 * reaches it: through an MUI component the element map renders, or as a
 * native element the theme's `[data-markdown]` rules style. A new element
 * (a parser upgrade, a new plugin) fails the coverage test until it's
 * mapped or styled and listed here.
 */
const HANDLED_ELEMENTS: Record<string, "mui" | "theme-rule"> = {
  // MUI components from the element map
  h2: "mui",
  h3: "mui",
  h4: "mui",
  h5: "mui",
  h6: "mui",
  p: "mui",
  a: "mui",
  code: "mui",
  hr: "mui",
  div: "mui", // TableContainer
  table: "mui",
  thead: "mui",
  tbody: "mui",
  tr: "mui",
  th: "mui",
  td: "mui",
  span: "mui", // VisuallyHidden's "(opens in a new tab)"
  // Native elements styled by the theme's [data-markdown] rules
  pre: "theme-rule", // [data-code-block]
  em: "theme-rule",
  strong: "theme-rule",
  del: "theme-rule",
  br: "theme-rule",
  ul: "theme-rule",
  ol: "theme-rule",
  li: "theme-rule",
  input: "theme-rule", // a task item's disabled checkbox
  label: "theme-rule", // wraps a task item, naming its checkbox
  blockquote: "theme-rule",
  sup: "theme-rule",
  section: "theme-rule", // footnote refs and the notes
};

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

  describe("links", () => {
    it("opens an external link in a new tab and says so", () => {
      render(
        <Markdown source="See [the docs](https://docs.example.com/guide)." />
      );
      const link = screen.getByRole("link", {
        name: "the docs (opens in a new tab)",
      });
      expect(link).toHaveAttribute("href", "https://docs.example.com/guide");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("keeps relative and same-origin links in the same tab", () => {
      render(
        <Markdown
          source={`[Stations](/stations) and [Help](${window.location.origin}/help)`}
        />
      );
      for (const name of ["Stations", "Help"]) {
        const link = screen.getByRole("link", { name });
        expect(link).not.toHaveAttribute("target");
      }
    });

    it("neutralises a javascript: URL", () => {
      const { container } = render(
        <Markdown source="[click](javascript:alert(1))" />
      );
      const hrefs = [...container.querySelectorAll("[href]")].map((el) =>
        el.getAttribute("href")
      );
      expect(hrefs.some((h) => /javascript:/i.test(h ?? ""))).toBe(false);
    });

    it("links a bare URL (GFM autolink)", () => {
      render(<Markdown source="Read https://docs.example.com/a today." />);
      expect(
        screen.getByRole("link", { name: /^https:\/\/docs\.example\.com\/a/ })
      ).toHaveAttribute("href", "https://docs.example.com/a");
    });
  });

  describe("images", () => {
    it("renders an image as a link to it, loading nothing", () => {
      const { container } = render(
        <Markdown source="![chart](https://img.example.com/a.png)" />
      );
      expect(container.querySelector("img")).toBeNull();
      const link = screen.getByRole("link", {
        name: "Image: chart (opens in a new tab)",
      });
      expect(link).toHaveAttribute("href", "https://img.example.com/a.png");
      expect(link).toHaveAttribute("target", "_blank");
    });

    it("names an image with no alt text by its URL", () => {
      render(<Markdown source="![](https://img.example.com/b.png)" />);
      expect(
        screen.getByRole("link", {
          name: "Image: https://img.example.com/b.png (opens in a new tab)",
        })
      ).toBeInTheDocument();
    });

    // Code review: an image inside a link would be a link inside a link
    // (invalid nested interactive content; a click opened the image).
    it("names a linked image inside its link rather than nesting a second link", () => {
      const { container } = render(
        <Markdown source="[![badge](https://img.example.com/b.png)](https://site.example.com)" />
      );
      expect(container.querySelector("a a")).toBeNull();
      const links = screen.getAllByRole("link");
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAttribute("href", "https://site.example.com");
      expect(links[0]).toHaveTextContent("Image: badge");
    });

    it("shows only the alt text for an unsafe image URL", () => {
      const { container } = render(
        <Markdown source="![tracker](javascript:alert(1))" />
      );
      expect(container.querySelector("img")).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      expect(container).toHaveTextContent("tracker");
    });
  });

  describe("lists", () => {
    it("keeps an ordered list's start", () => {
      const { container } = render(<Markdown source={"3. three\n4. four"} />);
      const ol = container.querySelector("ol");
      expect(ol).toHaveAttribute("start", "3");
      expect(within(ol as HTMLElement).getAllByRole("listitem")).toHaveLength(
        2
      );
    });

    it("nests a list inside a list item", () => {
      const { container } = render(
        <Markdown source={"1. outer\n   - inner a\n   - inner b"} />
      );
      expect(container.querySelector("ol > li > ul")).not.toBeNull();
      expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    });

    it("shows a task list's state without letting it be toggled", async () => {
      render(<Markdown source={"- [x] done\n- [ ] todo"} />);
      // Each checkbox is named by its item (axe: form fields have labels).
      expect(screen.getByRole("checkbox", { name: "done" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "todo" })).not.toBeChecked();
      const boxes = screen.getAllByRole("checkbox");
      expect(boxes).toHaveLength(2);
      boxes.forEach((box) => expect(box).toBeDisabled());
      expect(boxes[0]).toBeChecked();
      expect(boxes[1]).not.toBeChecked();
      await userEvent.click(boxes[1]);
      expect(boxes[1]).not.toBeChecked();
    });
  });

  // Code review: a label holds phrasing content only, and names its
  // checkbox by everything inside it.
  describe("task list labels", () => {
    it("labels a checkbox by its own item, leaving a nested list outside", () => {
      const { container } = render(
        <Markdown source={"- [ ] parent\n  - [x] child"} />
      );
      expect(container.querySelector("label ul, label ol")).toBeNull();
      expect(
        screen.getByRole("checkbox", { name: "parent" })
      ).not.toBeChecked();
      expect(screen.getByRole("checkbox", { name: "child" })).toBeChecked();
    });

    it("labels a loose item's checkbox inside its paragraph, not around it", () => {
      const { container } = render(<Markdown source={"- [ ] a\n\n- [x] b"} />);
      expect(container.querySelector("label p")).toBeNull();
      expect(container.querySelectorAll("p > label")).toHaveLength(2);
      expect(screen.getByRole("checkbox", { name: "a" })).not.toBeChecked();
      expect(screen.getByRole("checkbox", { name: "b" })).toBeChecked();
    });
  });

  it("renders a blockquote", () => {
    const { container } = render(<Markdown source="> quoted" />);
    expect(container.querySelector("blockquote")).toHaveTextContent("quoted");
  });

  it("renders inline code in the theme's monospace", () => {
    const { container } = render(<Markdown source="Run `npm test` now." />);
    const code = container.querySelector("p code");
    expect(code).toHaveTextContent("npm test");
    expect(code).toHaveClass("MuiTypography-monospace");
  });

  describe("code blocks", () => {
    afterEach(() => registerMarkdownCodeRenderer(null));

    // Named by its language and first line, so several blocks in one
    // answer don't share a region name (axe landmark-unique).
    it("renders a fenced block as a focusable region named by its language and first line", () => {
      const { container } = render(
        <Markdown source={"```sql\nselect 1;\n```"} />
      );
      const region = screen.getByRole("region", {
        name: "Code (sql): select 1;",
      });
      expect(region.tagName).toBe("PRE");
      expect(region).toHaveAttribute("data-code-block");
      // Core's own block is marked for the theme's markdown padding, which
      // a registered renderer (web's HighlightedCode) doesn't get.
      expect(region).toHaveAttribute("data-markdown-code");
      expect(region).toHaveAttribute("tabindex", "0");
      expect(region).toHaveTextContent("select 1;");
      // A fence's code isn't styled as inline code.
      expect(
        container.querySelector("pre .MuiTypography-monospace")
      ).toBeNull();
    });

    it("hands a fenced block to the registered renderer", () => {
      const renderer = jest.fn(({ code }: { code: string }) => (
        <div data-testid="highlighted">{code}</div>
      ));
      registerMarkdownCodeRenderer(renderer);
      render(<Markdown source={"```sql\nselect 1;\nselect 2;\n```"} />);
      expect(renderer).toHaveBeenCalledWith({
        code: "select 1;\nselect 2;",
        language: "sql",
        label: "Code (sql): select 1;",
      });
      expect(screen.getByTestId("highlighted")).toBeInTheDocument();
    });

    it("gives a fence with no language, or an indented block, a plain label", () => {
      const renderer = jest.fn(() => null);
      registerMarkdownCodeRenderer(renderer);
      render(<Markdown source={"```\nplain\n```\n\n    indented"} />);
      expect(renderer).toHaveBeenNthCalledWith(1, {
        code: "plain",
        language: null,
        label: "Code: plain",
      });
      expect(renderer).toHaveBeenNthCalledWith(2, {
        code: "indented",
        language: null,
        label: "Code: indented",
      });
    });

    it("reports whether a renderer is registered", () => {
      expect(hasMarkdownCodeRenderer()).toBe(false);
      registerMarkdownCodeRenderer(() => null);
      expect(hasMarkdownCodeRenderer()).toBe(true);
    });

    it("falls back to its own block once the renderer is cleared", () => {
      registerMarkdownCodeRenderer(() => <div data-testid="highlighted" />);
      registerMarkdownCodeRenderer(null);
      render(<Markdown source={"```\nx\n```"} />);
      expect(screen.queryByTestId("highlighted")).toBeNull();
      expect(
        screen.getByRole("region", { name: "Code: x" })
      ).toBeInTheDocument();
    });
  });

  describe("tables", () => {
    const TABLE = [
      "| Name | Count |",
      "|:-----|------:|",
      "| A    |     1 |",
      "| B    |     2 |",
    ].join("\n");

    it("scrolls inside a focusable region named by its headers", () => {
      render(<Markdown source={TABLE} />);
      const region = screen.getByRole("region", { name: "Table: Name, Count" });
      expect(region).toHaveAttribute("tabindex", "0");
      expect(within(region).getByRole("table")).toHaveClass("MuiTable-root");
    });

    it("renders header cells as column headers", () => {
      render(<Markdown source={TABLE} />);
      const headers = screen.getAllByRole("columnheader");
      expect(headers.map((h) => h.textContent)).toEqual(["Name", "Count"]);
      headers.forEach((h) => {
        expect(h.tagName).toBe("TH");
        expect(h).toHaveAttribute("scope", "col");
      });
    });

    it("honours column alignment", () => {
      render(<Markdown source={TABLE} />);
      const cells = screen.getAllByRole("cell");
      expect(cells[1]).toHaveClass("MuiTableCell-alignRight");
      expect(cells[0]).toHaveClass("MuiTableCell-alignLeft");
    });

    it("renders a table with missing cells", () => {
      render(
        <Markdown
          source={"| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |"}
        />
      );
      expect(screen.getAllByRole("row")).toHaveLength(3);
    });
  });

  it("renders a thematic break as a divider", () => {
    const { container } = render(<Markdown source={"above\n\n---\n\nbelow"} />);
    expect(container.querySelector("hr")).toHaveClass("MuiDivider-root");
  });

  describe("footnotes", () => {
    const SOURCE = "A claim.[^1]\n\n[^1]: The source.";

    it("links a reference to its note and back", () => {
      const { container } = render(<Markdown source={SOURCE} />);
      const ref = container.querySelector("sup a") as HTMLAnchorElement;
      const noteId = ref.getAttribute("href")!.slice(1);
      const note = container.querySelector(`[id="${noteId}"]`);
      expect(note).toHaveTextContent("The source.");
      const back = note!.querySelector("a[data-footnote-backref]");
      expect(back!.getAttribute("href")).toBe(`#${ref.id}`);
      // Its label is announced, not shown as a heading.
      const labelId = ref.getAttribute("aria-describedby")!;
      const label = container.querySelector(`[id="${labelId}"]`);
      expect(label).toHaveTextContent("Footnotes");
      expect(label!.tagName).toBe("P");
      expect(label).toHaveClass("sr-only");
      expect(screen.queryByRole("heading", { name: "Footnotes" })).toBeNull();
    });

    it("never repeats an id when two answers are on one page", () => {
      const { container } = render(
        <>
          <Markdown source={SOURCE} />
          <Markdown source={SOURCE} />
        </>
      );
      const ids = [...container.querySelectorAll("[id]")].map((el) => el.id);
      expect(new Set(ids).size).toBe(ids.length);
      // Each answer's references resolve inside that answer.
      container.querySelectorAll("[data-markdown]").forEach((answer) => {
        answer.querySelectorAll("a[href^='#']").forEach((a) => {
          const target = a.getAttribute("href")!.slice(1);
          expect(answer.querySelector(`[id="${target}"]`)).not.toBeNull();
        });
        answer.querySelectorAll("[aria-describedby]").forEach((el) => {
          const target = el.getAttribute("aria-describedby")!;
          expect(answer.querySelector(`[id="${target}"]`)).not.toBeNull();
        });
      });
    });
  });

  describe("robustness", () => {
    it("shows raw HTML as text, never as elements", () => {
      const { container } = render(
        <Markdown source={'<b>bold</b> <script>alert("x")</script>'} />
      );
      expect(container.querySelector("b, script")).toBeNull();
      expect(root(container)).toHaveTextContent("<b>bold</b>");
    });

    it("renders an unclosed fence mid-stream", () => {
      render(<Markdown source={"Here:\n\n```js\nconst partial = "} />);
      expect(
        screen.getByRole("region", { name: "Code (js): const partial =" })
      ).toHaveTextContent("const partial =");
    });

    it("renders an empty source as an empty root", () => {
      const { container } = render(<Markdown source="" />);
      expect(root(container)).toBeEmptyDOMElement();
    });
  });

  it("emits only elements the element map or the theme accounts for", () => {
    const { container } = render(<Markdown source={MARKDOWN_ALL_ELEMENTS} />);
    const emitted = new Set(
      [...root(container).querySelectorAll("*")].map((el) =>
        el.tagName.toLowerCase()
      )
    );
    const unhandled = [...emitted].filter((tag) => !(tag in HANDLED_ELEMENTS));
    expect(unhandled).toEqual([]);
    // The fixture really does exercise them: nothing listed goes unseen.
    const unseen = Object.keys(HANDLED_ELEMENTS).filter(
      (tag) => !emitted.has(tag)
    );
    expect(unseen).toEqual([]);
    // Neither raw HTML nor an image ever becomes an element.
    expect(root(container).querySelector("img, script, b")).toBeNull();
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

  // Every element, in every theme: the theme's rules (#1138) shouldn't
  // introduce a violation anywhere.
  it.each(Object.keys(THEME_MAP))(
    "has no axe violations with every element under %s",
    async (name) => {
      const { container } = render(
        <ThemeProvider defaultTheme={name as keyof typeof THEME_MAP}>
          <Markdown source={MARKDOWN_ALL_ELEMENTS} />
        </ThemeProvider>
      );
      await expectNoAxeViolations(container);
    }
  );
});
