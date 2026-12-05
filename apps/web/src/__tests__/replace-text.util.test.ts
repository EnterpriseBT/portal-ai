/**
 * #1220: edits a code field makes for the user (a Format, a chip insert) go
 * through the browser's editing path, so Ctrl/Cmd+Z undoes them.
 */
import { jest } from "@jest/globals";

import { replaceText } from "../utils/replace-text.util";

const original = document.execCommand;

function textarea(value: string): HTMLTextAreaElement {
  const el = document.createElement("textarea");
  el.value = value;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.execCommand = original;
  document.body.innerHTML = "";
});

describe("replaceText", () => {
  it("selects the range on the focused field and inserts through execCommand", () => {
    const el = textarea("abcdef");
    const seen: { selection: [number, number]; focused: boolean }[] = [];
    document.execCommand = jest.fn((command: string) => {
      expect(command).toBe("insertText");
      seen.push({
        selection: [el.selectionStart, el.selectionEnd],
        focused: document.activeElement === el,
      });
      return true;
    }) as typeof document.execCommand;

    expect(replaceText(el, 2, 4, "XY")).toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith(
      "insertText",
      false,
      "XY"
    );
    expect(seen).toEqual([{ selection: [2, 4], focused: true }]);
  });

  it("reports false when the browser refuses the command", () => {
    const el = textarea("abc");
    document.execCommand = jest.fn(() => false) as typeof document.execCommand;
    expect(replaceText(el, 0, 3, "x")).toBe(false);
  });

  it("reports false when execCommand is missing or throws", () => {
    const el = textarea("abc");
    // @ts-expect-error: a browser without the command
    document.execCommand = undefined;
    expect(replaceText(el, 0, 3, "x")).toBe(false);
    document.execCommand = jest.fn(() => {
      throw new Error("not supported");
    }) as typeof document.execCommand;
    expect(replaceText(el, 0, 3, "x")).toBe(false);
  });
});
