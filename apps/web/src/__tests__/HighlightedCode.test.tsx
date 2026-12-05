import { jest } from "@jest/globals";

const { render, screen, fireEvent, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { HighlightedCode } =
  await import("../components/HighlightedCode.component");
const { loadHighlighter, peekHighlighter } =
  await import("../utils/code-highlight.util");

// #1220: highlight.js loads on demand. This block runs first, while this
// file's module registry hasn't loaded it yet.
describe("HighlightedCode before the highlighter loads (#1220)", () => {
  it("renders plain text in the same box, then highlights in place", async () => {
    expect(peekHighlighter()).toBeNull();
    render(
      <HighlightedCode
        label="Result"
        code='{"id": 1923}'
        language="json"
        data-testid="hc-lazy"
      />
    );
    const block = screen.getByTestId("hc-lazy");
    expect(block).toHaveTextContent('{"id": 1923}');
    expect(block.querySelector("[class^='hljs-']")).toBeNull();

    await waitFor(() =>
      expect(block.querySelector(".hljs-number")).toHaveTextContent("1923")
    );
    // The same element: highlighting arrived in place, nothing remounted.
    expect(screen.getByTestId("hc-lazy")).toBe(block);
  });

  it("keeps its copy button while loading and after", async () => {
    const { unmount } = render(
      <HighlightedCode
        label="Result"
        code="SELECT 1;"
        language="sql"
        data-testid="hc-copy"
      />
    );
    expect(
      screen.getByRole("button", { name: "Copy code" })
    ).toBeInTheDocument();
    await loadHighlighter();
    await waitFor(() =>
      expect(
        screen.getByTestId("hc-copy").querySelector(".hljs-keyword")
      ).not.toBeNull()
    );
    expect(
      screen.getByRole("button", { name: "Copy code" })
    ).toBeInTheDocument();
    unmount();
  });
});

describe("HighlightedCode", () => {
  beforeAll(async () => {
    await loadHighlighter();
  });

  it("renders plain monospaced code when no language is provided", () => {
    render(
      <HighlightedCode
        label="Snippet"
        code='const x = "hello";'
        data-testid="hc-plain"
      />
    );
    const block = screen.getByTestId("hc-plain");
    expect(block.textContent).toBe('const x = "hello";');
    // No hljs token classes when language is omitted.
    expect(block.querySelector(".hljs-keyword")).toBeNull();
    expect(block.querySelector(".hljs-string")).toBeNull();
  });

  it("highlights TypeScript keywords + strings when language='typescript'", () => {
    render(
      <HighlightedCode
        label="Snippet"
        code='const greet: string = "hello";'
        language="typescript"
        data-testid="hc-ts"
      />
    );
    const block = screen.getByTestId("hc-ts");
    // The full text is preserved verbatim …
    expect(block.textContent).toBe('const greet: string = "hello";');
    // … but tokens are wrapped in hljs class spans.
    expect(block.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(block.querySelector(".hljs-string")?.textContent).toBe('"hello"');
  });

  it("highlights JSON strings + numbers when language='json'", () => {
    render(
      <HighlightedCode
        label="Snippet"
        code='{"name": "Acme", "founded": 1923}'
        language="json"
        data-testid="hc-json"
      />
    );
    const block = screen.getByTestId("hc-json");
    expect(block.textContent).toBe('{"name": "Acme", "founded": 1923}');
    expect(block.querySelector(".hljs-number")?.textContent).toBe("1923");
    expect(
      Array.from(block.querySelectorAll(".hljs-string")).map(
        (n) => n.textContent
      )
    ).toContain('"Acme"');
  });

  it("renders a copy button by default + writes the code to the clipboard on click", async () => {
    const writeText = jest
      .fn<(t: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <HighlightedCode
        label="Snippet"
        code='{"x":1}'
        language="json"
        data-testid="hc-copy"
      />
    );
    const copyButton = screen.getByTestId("hc-copy-copy");
    expect(copyButton).toBeInTheDocument();
    fireEvent.click(copyButton);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('{"x":1}');
    });
  });

  it("hides the copy button when showCopyButton=false", () => {
    render(
      <HighlightedCode
        label="Snippet"
        code='{"x":1}'
        showCopyButton={false}
        data-testid="hc-no-copy"
      />
    );
    expect(screen.queryByTestId("hc-no-copy-copy")).not.toBeInTheDocument();
  });

  // #1138: the fence languages agents write most, beyond the original five.
  it.each([
    ["sql", "SELECT name FROM users WHERE id = 1;", "SELECT"],
    ["bash", "if [ -f x ]; then echo ok; fi", "if"],
    ["yaml", "name: portal\nreplicas: 2", null],
  ] as const)("highlights %s", (language, code, keyword) => {
    render(
      <HighlightedCode
        label="Snippet"
        code={code}
        language={language}
        data-testid={`hc-${language}`}
      />
    );
    const block = screen.getByTestId(`hc-${language}`);
    expect(block.textContent).toBe(code);
    expect(block.querySelector("[class^='hljs-']")).not.toBeNull();
    if (keyword) {
      expect(block.querySelector(".hljs-keyword")?.textContent).toBe(keyword);
    }
  });

  it("falls back to plain text for an unsupported language", () => {
    // The HighlightLanguage type is the public contract, but at runtime
    // a string we don't recognise should degrade gracefully rather than
    // throw. Cast to bypass the compile-time check that this test is
    // guarding against runtime regression.
    render(
      <HighlightedCode
        label="Snippet"
        code="lambda x: x + 1"
        language={"haskell" as never}
        data-testid="hc-fallback"
      />
    );
    const block = screen.getByTestId("hc-fallback");
    expect(block.textContent).toBe("lambda x: x + 1");
    expect(block.querySelector(".hljs-keyword")).toBeNull();
  });

  describe("scrolling (#799)", () => {
    // jsdom has no layout: every box measures 0 × 0. Overflow is faked by
    // giving every element taller content than its box.
    let restore: (() => void) | null = null;
    const overflow = () => {
      const scroll = Object.getOwnPropertyDescriptor(
        Element.prototype,
        "scrollHeight"
      )!;
      Object.defineProperty(Element.prototype, "scrollHeight", {
        configurable: true,
        get: () => 500,
      });
      restore = () =>
        Object.defineProperty(Element.prototype, "scrollHeight", scroll);
    };
    afterEach(() => {
      restore?.();
      restore = null;
    });

    it("is a focusable region named by its label while it overflows, so a keyboard can scroll it", () => {
      overflow();
      render(<HighlightedCode label="Result" code='{"x":1}' language="json" />);
      const region = screen.getByRole("region", { name: "Result" });
      expect(region.tagName).toBe("PRE");
      expect(region).toHaveAttribute("tabindex", "0");
      // Colours come from the theme's [data-code-block] rules (palette.code).
      expect(region).toHaveAttribute("data-code-block");
      region.focus();
      expect(region).toHaveFocus();
    });

    it("is neither a region nor a tab stop when it fits", () => {
      render(
        <HighlightedCode
          label="Result"
          code='{"x":1}'
          language="json"
          data-testid="fits"
        />
      );
      expect(screen.queryByRole("region", { name: "Result" })).toBeNull();
      const block = screen.getByTestId("fits");
      expect(block).not.toHaveAttribute("tabindex");
      expect(block).not.toHaveAttribute("aria-label");
    });

    it("has no axe violations while it overflows", async () => {
      overflow();
      const { container } = render(
        <HighlightedCode label="Result" code='{"x":1}' language="json" />
      );
      await expectNoAxeViolations(container);
    });
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <HighlightedCode label="Result" code='{"x":1}' language="json" />
    );
    await expectNoAxeViolations(container);
  });
});
