import "@testing-library/jest-dom";
import { createRef } from "react";
import { jest } from "@jest/globals";
import TextField from "@mui/material/TextField";

import { render, screen, fireEvent, expectNoAxeViolations } from "./test-utils";
import { CodeInputUI } from "../components/CodeInput.component";

function Field(props: {
  value: string;
  onChange?: (v: string) => void;
  language?: "json" | "graphql";
  helperText?: string;
  invalid?: boolean;
}) {
  return (
    <TextField
      label="Variables (JSON)"
      value={props.value}
      onChange={(e) => props.onChange?.(e.target.value)}
      multiline
      error={props.invalid}
      helperText={props.helperText}
      slotProps={{
        input: { inputComponent: CodeInputUI as never },
        htmlInput: {
          "aria-invalid": props.invalid ?? false,
          language: props.language ?? "json",
          minRows: 3,
        },
      }}
    />
  );
}

describe("CodeInputUI (#1164)", () => {
  it("is a labelled textarea over a hidden highlighted copy, with no axe violations", async () => {
    const { container } = render(<Field value='{ "first": 50 }' />);
    const textarea = screen.getByRole("textbox", { name: "Variables (JSON)" });
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea).toHaveValue('{ "first": 50 }');

    const pre = container.querySelector("[data-code-input] > pre")!;
    expect(pre).toHaveAttribute("aria-hidden", "true");
    expect(pre).toHaveAttribute("data-code-block");
    expect(pre.querySelector(".hljs-attr")).toHaveTextContent('"first"');
    expect(pre.querySelector(".hljs-number")).toHaveTextContent("50");
    await expectNoAxeViolations(container);
  });

  it("highlights GraphQL", () => {
    const { container } = render(
      <Field language="graphql" value="query($after: String) { x }" />
    );
    expect(
      container.querySelector("[data-code-input] > pre .hljs-keyword")
    ).toHaveTextContent("query");
  });

  it("reports typing, and keeps the copy in step with the value", () => {
    const onChange = jest.fn();
    const { container, rerender } = render(
      <Field value="" onChange={onChange} />
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: '{"a":1}' },
    });
    expect(onChange).toHaveBeenCalledWith('{"a":1}');
    rerender(<Field value='{"a":1}' onChange={onChange} />);
    expect(
      container.querySelector("[data-code-input] > pre")
    ).toHaveTextContent('{"a":1}');
  });

  it("renders typed markup as text, never as elements", () => {
    const { container } = render(
      <Field value={'{ "x": "<img src=x onerror=alert(1)>" }'} />
    );
    expect(container.querySelector("[data-code-input] img")).toBeNull();
    expect(
      container.querySelector("[data-code-input] > pre")
    ).toHaveTextContent("<img src=x onerror=alert(1)>");
  });

  it("keeps the field's validation wiring: aria-invalid and the helper text", () => {
    render(
      <Field value="{" invalid helperText="Variables must be valid JSON." />
    );
    const textarea = screen.getByRole("textbox", { name: "Variables (JSON)" });
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(textarea).toHaveAccessibleDescription(
      "Variables must be valid JSON."
    );
  });

  it("forwards its ref to the textarea and keeps its props off the DOM", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <CodeInputUI ref={ref} language="json" minRows={4} value="" readOnly />
    );
    expect(ref.current?.tagName).toBe("TEXTAREA");
    expect(ref.current).not.toHaveAttribute("language");
    expect(ref.current).not.toHaveAttribute("minrows");
  });
});
