/**
 * #1220: a failed load (offline, or a deploy that replaced the chunk) isn't
 * remembered: the next call tries again.
 */
import { loadHighlighter, peekHighlighter } from "../utils/code-highlight.util";

describe("loadHighlighter after a failed load", () => {
  it("rejects, stays unloaded, and loads on the next call", async () => {
    await expect(
      loadHighlighter(() => Promise.reject(new Error("chunk failed to load")))
    ).rejects.toThrow("chunk failed to load");
    expect(peekHighlighter()).toBeNull();

    const h = await loadHighlighter();
    expect(h.highlight("1", "json")).toContain("hljs-number");
    expect(peekHighlighter()).toBe(h);
  });
});
