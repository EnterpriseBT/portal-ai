/**
 * #1220: highlight.js loads on demand, through one memoised loader and one
 * hook, so a page with no code never downloads it.
 */
import { renderHook, waitFor } from "./test-utils";
import {
  HIGHLIGHT_MAX_CHARS,
  loadHighlighter,
  peekHighlighter,
  useHighlightedHtml,
} from "../utils/code-highlight.util";

describe("useHighlightedHtml before the highlighter loads", () => {
  // Runs first: this file's module registry hasn't loaded the highlighter.
  it("is null (plain text) until the highlighter loads, then highlighted HTML", async () => {
    expect(peekHighlighter()).toBeNull();
    const { result } = renderHook(() => useHighlightedHtml('{"a": 1}', "json"));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toContain("hljs-number"));
  });
});

describe("loadHighlighter", () => {
  it("loads once: every call shares one promise and one highlighter", async () => {
    const first = loadHighlighter();
    expect(loadHighlighter()).toBe(first);
    expect(await first).toBe(await loadHighlighter());
  });

  it("is peekable once loaded, so a remount highlights on its first render", async () => {
    const h = await loadHighlighter();
    expect(peekHighlighter()).toBe(h);
    const { result } = renderHook(() => useHighlightedHtml("SELECT 1", "sql"));
    expect(result.current).toContain("hljs-keyword");
  });
});

describe("useHighlightedHtml once loaded", () => {
  beforeAll(async () => {
    await loadHighlighter();
  });

  it("is null without a language", () => {
    const { result } = renderHook(() => useHighlightedHtml("x", undefined));
    expect(result.current).toBeNull();
  });

  it("is null for a language it doesn't know", () => {
    const { result } = renderHook(() => useHighlightedHtml("x", "cobol"));
    expect(result.current).toBeNull();
  });

  it("is null past the size limit", () => {
    const big = "1".repeat(HIGHLIGHT_MAX_CHARS + 1);
    const { result } = renderHook(() => useHighlightedHtml(big, "json"));
    expect(result.current).toBeNull();
  });

  it("highlights a JSON template as JSON", () => {
    const { result } = renderHook(() =>
      useHighlightedHtml('{"size": 50}', "json-template")
    );
    expect(result.current).toContain("hljs-number");
  });

  it("escapes the source, so typed markup stays text", () => {
    const { result } = renderHook(() =>
      useHighlightedHtml('{"x": "<img src=x>"}', "json")
    );
    expect(result.current).not.toContain("<img");
    expect(result.current).toContain("&lt;img");
  });
});
