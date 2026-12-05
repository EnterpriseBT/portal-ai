/**
 * #1138: web hands core's Markdown its syntax highlighter. A fenced block in
 * an answer renders through HighlightedCode (the app's code colours, copy
 * button, scroll region), with markdown's language tags mapped to its own.
 */
const { expectNoAxeViolations, render, screen, waitFor } =
  await import("./test-utils");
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

  // Code review: a plain-object lookup returned Object for "constructor",
  // which HighlightedCode then threw on, taking the whole answer down.
  it("treats an object-property name as an unknown language", () => {
    for (const tag of [
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(toHighlightLanguage(tag)).toBeUndefined();
    }
    const { container } = render(
      <>
        {renderMarkdownCode({
          code: "x = 1",
          language: "constructor",
          label: "Code (constructor): x = 1",
        })}
      </>
    );
    expect(container.querySelector("[data-code-block]")).toHaveTextContent(
      "x = 1"
    );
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
    // #1220: highlighting arrives once the highlighter has loaded.
    await waitFor(() =>
      expect(block?.querySelector(".hljs-keyword")).not.toBeNull()
    );
    expect(screen.getByRole("button", { name: /copy/i })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("registers itself with core's Markdown", () => {
    expect(hasMarkdownCodeRenderer()).toBe(false);
    registerMarkdownCodeHighlighting();
    expect(hasMarkdownCodeRenderer()).toBe(true);
  });
});
