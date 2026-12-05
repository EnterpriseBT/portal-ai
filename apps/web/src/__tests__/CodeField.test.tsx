/**
 * #1220: the shared code field. Highlighted, formattable (a button and
 * Shift+Alt+F), and still an ordinary labelled, validated, tabbable field.
 */
import "@testing-library/jest-dom";
import { useState } from "react";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  fireEvent,
  waitFor,
  expectNoAxeViolations,
} from "./test-utils";
import {
  CodeFieldUI,
  type CodeFieldUIProps,
} from "../components/CodeField.component";
import { loadHighlighter } from "../utils/code-highlight.util";
import type { FormatResult } from "../utils/code-format.util";

const MINIFIED = '{"first":50,"after":"{{cursor}}"}';
const FORMATTED = '{\n  "first": 50,\n  "after": "{{cursor}}"\n}';

/** Holds its own value, as a form would, and reports changes. */
function Controlled(
  props: Partial<CodeFieldUIProps> & {
    initial?: string;
    onValue?: (v: string) => void;
  }
) {
  const { initial = MINIFIED, onValue, ...rest } = props;
  const [value, setValue] = useState(initial);
  return (
    <>
      <CodeFieldUI
        label="Variables (JSON)"
        language="json"
        value={value}
        onChange={(v) => {
          setValue(v);
          onValue?.(v);
        }}
        {...rest}
      />
      <button type="button">Next control</button>
    </>
  );
}

const field = () => screen.getByRole("textbox", { name: "Variables (JSON)" });
const formatButton = () => screen.getByRole("button", { name: /^format/i });

beforeAll(async () => {
  await loadHighlighter();
});

describe("CodeFieldUI (#1220)", () => {
  it("is a labelled field with its helper text and aria-invalid, highlighted, with no axe violations", async () => {
    const { container } = render(
      <Controlled error helperText="Variables must be valid JSON." />
    );
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field()).toHaveAccessibleDescription(
      "Variables must be valid JSON."
    );
    expect(
      container.querySelector("[data-code-input] > pre .hljs-number")
    ).toHaveTextContent("50");
    await expectNoAxeViolations(container);
  });

  it("formats with the Format button", async () => {
    const onValue = jest.fn();
    render(<Controlled onValue={onValue} />);
    expect(formatButton()).toHaveAttribute("aria-keyshortcuts", "Shift+Alt+F");
    await userEvent.click(formatButton());
    await waitFor(() => expect(field()).toHaveValue(FORMATTED));
    expect(onValue).toHaveBeenLastCalledWith(FORMATTED);
  });

  it("formats with Shift+Alt+F, matched by key position", async () => {
    render(<Controlled />);
    // On a Mac, Option+Shift+F reports key "Ï"; code stays "KeyF".
    fireEvent.keyDown(field(), {
      key: "Ï",
      code: "KeyF",
      shiftKey: true,
      altKey: true,
    });
    await waitFor(() => expect(field()).toHaveValue(FORMATTED));
  });

  it("ignores other Alt+Shift chords and Ctrl+Shift+Alt+F", async () => {
    const format = jest.fn(
      async (): Promise<FormatResult> => ({ ok: true, text: "x" })
    );
    render(<Controlled format={format} />);
    fireEvent.keyDown(field(), { code: "KeyG", shiftKey: true, altKey: true });
    fireEvent.keyDown(field(), {
      code: "KeyF",
      shiftKey: true,
      altKey: true,
      ctrlKey: true,
    });
    fireEvent.keyDown(field(), { code: "KeyF", altKey: true });
    expect(format).not.toHaveBeenCalled();
  });

  it("shows why a format failed, changes nothing, and leaves the error state alone", async () => {
    const { container } = render(<Controlled initial='{"a":}' />);
    await userEvent.click(formatButton());
    const reason = "Can't format: the JSON isn't valid at line 1, column 6.";
    expect(await screen.findByRole("status")).toHaveTextContent(reason);
    expect(screen.getByText(reason, { selector: "p" })).toBeVisible();
    expect(field()).toHaveValue('{"a":}');
    expect(field()).toHaveAttribute("aria-invalid", "false");
    await expectNoAxeViolations(container);
  });

  it("clears the reason on the next change", async () => {
    render(<Controlled initial='{"a":}' />);
    await userEvent.click(formatButton());
    await waitFor(() =>
      expect(screen.getByRole("status")).not.toBeEmptyDOMElement()
    );
    fireEvent.change(field(), { target: { value: '{"a":1}' } });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("reads Formatting… while a format runs, and ignores a second press", async () => {
    let finish: (r: FormatResult) => void = () => {};
    const format = jest.fn(
      () => new Promise<FormatResult>((resolve) => (finish = resolve))
    );
    render(<Controlled format={format} />);
    await userEvent.click(formatButton());
    expect(formatButton()).toHaveAccessibleName("Formatting…");
    expect(formatButton()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(formatButton());
    expect(format).toHaveBeenCalledTimes(1);
    finish({ ok: true, text: FORMATTED });
    await waitFor(() => expect(field()).toHaveValue(FORMATTED));
    expect(formatButton()).toHaveAccessibleName("Format");
  });

  it("has no Format for JSONata, which has no formatter", () => {
    render(
      <CodeFieldUI
        label="Transform expression"
        language="jsonata"
        value="data.items"
        onChange={() => {}}
      />
    );
    expect(screen.queryByRole("button", { name: /^format/i })).toBeNull();
  });

  it("has no Format on a read-only or disabled field", () => {
    const { rerender } = render(
      <CodeFieldUI label="Q" language="json" value="" onChange={() => {}} />
    );
    expect(
      screen.getByRole("button", { name: /^format/i })
    ).toBeInTheDocument();
    rerender(
      <CodeFieldUI
        label="Q"
        language="json"
        value=""
        onChange={() => {}}
        readOnly
      />
    );
    expect(screen.queryByRole("button", { name: /^format/i })).toBeNull();
    rerender(
      <CodeFieldUI
        label="Q"
        language="json"
        value=""
        onChange={() => {}}
        disabled
      />
    );
    expect(screen.queryByRole("button", { name: /^format/i })).toBeNull();
  });

  it("does nothing on Shift+Alt+F in a read-only field", () => {
    const format = jest.fn(
      async (): Promise<FormatResult> => ({ ok: true, text: "x" })
    );
    render(<Controlled readOnly format={format} />);
    fireEvent.keyDown(field(), { code: "KeyF", shiftKey: true, altKey: true });
    expect(format).not.toHaveBeenCalled();
  });

  it("lets Tab leave the field, and Shift+Tab come back", async () => {
    render(<Controlled />);
    field().focus();
    await userEvent.tab();
    expect(formatButton()).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Next control" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    expect(field()).toHaveFocus();
  });

  it("keeps the field focused when Format is pressed with a pointer", async () => {
    render(<Controlled />);
    field().focus();
    await userEvent.click(formatButton());
    expect(field()).toHaveFocus();
  });

  it("merges the caller's ref with its own", () => {
    const ref = { current: null as HTMLTextAreaElement | null };
    render(<Controlled inputRef={ref} />);
    expect(ref.current).toBe(field());
  });

  it("takes its name from aria-label when it has no label", () => {
    render(
      <CodeFieldUI
        aria-label="Body template"
        language="json-template"
        value=""
        onChange={() => {}}
      />
    );
    expect(
      screen.getByRole("textbox", { name: "Body template" })
    ).toBeInTheDocument();
  });

  it("drops a format whose text was edited while it ran, keeping what was typed (code review)", async () => {
    let finish: (r: FormatResult) => void = () => {};
    const format = jest.fn(
      () => new Promise<FormatResult>((resolve) => (finish = resolve))
    );
    render(<Controlled format={format} />);
    await userEvent.click(formatButton());
    fireEvent.change(field(), { target: { value: `${MINIFIED} ` } });
    finish({ ok: true, text: FORMATTED });
    await waitFor(() => expect(formatButton()).toHaveAccessibleName("Format"));
    expect(field()).toHaveValue(`${MINIFIED} `);
    expect(screen.getByRole("status")).toHaveTextContent(
      "The text changed while formatting. Press Format again."
    );
  });

  it("runs one format for two triggers in the same moment", async () => {
    const format = jest.fn(
      async (): Promise<FormatResult> => ({ ok: true, text: FORMATTED })
    );
    render(<Controlled format={format} />);
    const chord = { code: "KeyF", shiftKey: true, altKey: true };
    fireEvent.keyDown(field(), chord);
    fireEvent.keyDown(field(), chord);
    await waitFor(() => expect(field()).toHaveValue(FORMATTED));
    expect(format).toHaveBeenCalledTimes(1);
  });

  it("recovers from a formatter that throws: says so and can format again", async () => {
    const format = jest
      .fn<() => Promise<FormatResult>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ ok: true, text: FORMATTED });
    render(<Controlled format={format} />);
    await userEvent.click(formatButton());
    expect(
      await screen.findByText("Couldn't format. Try again.", { selector: "p" })
    ).toBeVisible();
    expect(formatButton()).toHaveAccessibleName("Format");
    await userEvent.click(formatButton());
    await waitFor(() => expect(field()).toHaveValue(FORMATTED));
  });

  it("floats Format over the field's top-right corner, with no Copy unless asked", () => {
    const { container } = render(<Controlled />);
    const actions = container.querySelector(
      "[data-code-field] > [data-code-field-actions]"
    );
    expect(actions).toContainElement(formatButton());
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
  });

  it("copies the field's text with Copy, then says Copied", async () => {
    const writeText = jest.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { container } = render(<Controlled copyable />);
    await userEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith(MINIFIED);
    expect(
      await screen.findByRole("button", { name: "Copied" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("offers Copy on a read-only field, without Format", () => {
    render(<Controlled readOnly copyable />);
    expect(
      screen.getByRole("button", { name: "Copy code" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^format/i })).toBeNull();
  });

  describe("a format too large for browser undo (smoke walk)", () => {
    // 201 lines once formatted: past UNDOABLE_FORMAT_MAX_LINES.
    const big = `[${Array.from({ length: 199 }, (_, i) => i).join(",")}]`;
    const bigFormatted = `[\n${Array.from({ length: 199 }, (_, i) => `  ${i}`).join(",\n")}\n]`;

    it("sets the text without insertText, and offers Undo format", async () => {
      const original = document.execCommand;
      const execCommand = jest.fn(() => true);
      document.execCommand = execCommand as typeof document.execCommand;
      try {
        render(<Controlled initial={big} />);
        await userEvent.click(formatButton());
        await waitFor(() => expect(field()).toHaveValue(bigFormatted));
        expect(execCommand).not.toHaveBeenCalled();
        expect(screen.getByRole("status")).toHaveTextContent(
          "Formatted. Ctrl+Z can't undo a format this large."
        );
        await userEvent.click(
          screen.getByRole("button", { name: "Undo format" })
        );
        expect(field()).toHaveValue(big);
        expect(
          screen.queryByRole("button", { name: "Undo format" })
        ).toBeNull();
      } finally {
        document.execCommand = original;
      }
    });

    it("still uses insertText for a format within the limit", async () => {
      const original = document.execCommand;
      const execCommand = jest.fn(() => true);
      document.execCommand = execCommand as typeof document.execCommand;
      try {
        render(<Controlled />);
        await userEvent.click(formatButton());
        await waitFor(() => expect(execCommand).toHaveBeenCalled());
        expect(
          screen.queryByRole("button", { name: "Undo format" })
        ).toBeNull();
      } finally {
        document.execCommand = original;
      }
    });

    it("drops Undo format on the next edit", async () => {
      render(<Controlled initial={big} />);
      await userEvent.click(formatButton());
      await screen.findByRole("button", { name: "Undo format" });
      fireEvent.change(field(), { target: { value: `${bigFormatted} ` } });
      expect(screen.queryByRole("button", { name: "Undo format" })).toBeNull();
    });
  });
});
