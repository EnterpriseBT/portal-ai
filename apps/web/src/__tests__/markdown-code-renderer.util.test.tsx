/**
 * #1138: web hands core's Markdown its syntax highlighter. A fenced block in
 * an answer renders through HighlightedCode (the app's code colours, copy
 * button, scroll region), with markdown's language tags mapped to its own.
 */
const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { hasMarkdownCodeRenderer, registerMarkdownCodeRenderer } =
  await import("@portalai/core/ui");
const {
  registerMarkdownCodeHighlighting,
  renderMarkdownCode,
  toHighlightLanguage,
} = await import("../utils/markdown-code-renderer.util");

afterEach(() => registerMarkdownCodeRenderer(null));

describe("markdown code highlighting (#1138)", () => {
  it("maps markdown's language tags to HighlightedCode's", () => {
    expect(
      ["js", "ts", "py", "cs", "c#", "sh", "shell", "zsh", "yml"].map(
        toHighlightLanguage
      )
    ).toEqual([
      "javascript",
      "typescript",
      "python",
      "csharp",
      "csharp",
      "bash",
      "bash",
      "bash",
      "yaml",
    ]);
    expect(
      ["sql", "json", "bash", "yaml", "typescript"].map(toHighlightLanguage)
    ).toEqual(["sql", "json", "bash", "yaml", "typescript"]);
  });

  it("leaves an unknown or missing language unhighlighted", () => {
    expect(toHighlightLanguage("haskell")).toBeUndefined();
    expect(toHighlightLanguage(null)).toBeUndefined();
  });

  it("renders a block as highlighted code named by its label", async () => {
    const { container } = render(
      <>
        {renderMarkdownCode({
          code: "SELECT region FROM orders;",
          language: "sql",
          label: "Code (sql): SELECT region FROM orders;",
        })}
      </>
    );
    const block = container.querySelector("[data-code-block]");
    expect(block).toHaveTextContent("SELECT region FROM orders;");
    expect(block?.querySelector(".hljs-keyword")).not.toBeNull();
    expect(screen.getByRole("button", { name: /copy/i })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("registers itself with core's Markdown", () => {
    expect(hasMarkdownCodeRenderer()).toBe(false);
    registerMarkdownCodeHighlighting();
    expect(hasMarkdownCodeRenderer()).toBe(true);
  });
});
