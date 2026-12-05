import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  fireEvent,
  waitFor,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import {
  GraphqlRequestFieldsUI,
  type GraphqlRequestFieldsUIProps,
} from "../GraphqlRequestFields.component";

function makeProps(
  overrides: Partial<GraphqlRequestFieldsUIProps> = {}
): GraphqlRequestFieldsUIProps {
  return {
    query: "",
    variables: "",
    onQueryChange: jest.fn(),
    onVariablesChange: jest.fn(),
    onQueryBlur: jest.fn(),
    onVariablesBlur: jest.fn(),
    ...overrides,
  };
}

describe("GraphqlRequestFieldsUI (#1164)", () => {
  it("renders a required query and optional variables, with no axe violations", async () => {
    const { container } = render(<GraphqlRequestFieldsUI {...makeProps()} />);
    expect(screen.getByRole("textbox", { name: /^query/i })).toBeRequired();
    expect(
      screen.getByRole("textbox", { name: /variables \(json\)/i })
    ).not.toBeRequired();
    expect(
      screen.getByRole("textbox", { name: /^query/i })
    ).toHaveAccessibleDescription(
      /pass values that change per page as \$variables/i
    );
    expect(
      screen.getByRole("textbox", { name: /variables \(json\)/i })
    ).toHaveAccessibleDescription(
      /with relay, the cursor variable is set for you/i
    );
    await expectNoAxeViolations(container);
  });

  it("reports edits and blurs", async () => {
    const props = makeProps();
    render(<GraphqlRequestFieldsUI {...props} />);
    const query = screen.getByRole("textbox", { name: /^query/i });
    await userEvent.type(query, "q");
    expect(props.onQueryChange).toHaveBeenCalledWith("q");
    fireEvent.blur(query);
    expect(props.onQueryBlur).toHaveBeenCalled();

    const variables = screen.getByRole("textbox", {
      name: /variables \(json\)/i,
    });
    fireEvent.change(variables, { target: { value: '{"first":1}' } });
    expect(props.onVariablesChange).toHaveBeenCalledWith('{"first":1}');
  });

  it("shows an error only once its field is touched, marking the field invalid", async () => {
    const { rerender, container } = render(
      <GraphqlRequestFieldsUI
        {...makeProps({ variablesError: "Variables must be valid JSON." })}
      />
    );
    expect(
      screen.queryByText("Variables must be valid JSON.")
    ).not.toBeInTheDocument();

    rerender(
      <GraphqlRequestFieldsUI
        {...makeProps({
          variablesError: "Variables must be valid JSON.",
          variablesTouched: true,
        })}
      />
    );
    expect(
      screen.getByText("Variables must be valid JSON.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: /variables \(json\)/i })
    ).toHaveAttribute("aria-invalid", "true");
    await expectNoAxeViolations(container);
  });

  it("names a missing query", () => {
    render(
      <GraphqlRequestFieldsUI
        {...makeProps({
          queryError: "Enter a GraphQL query.",
          queryTouched: true,
        })}
      />
    );
    expect(
      screen.getByRole("textbox", { name: /^query/i })
    ).toHaveAccessibleDescription("Enter a GraphQL query.");
  });
});

describe("GraphqlRequestFieldsUI — placeholder chips (#1164)", () => {
  it("inserts a quoted placeholder at the Variables caret", async () => {
    const props = makeProps({ variables: '{ "first": 50, "after":  }' });
    render(<GraphqlRequestFieldsUI {...props} />);
    const variables = screen.getByRole("textbox", {
      name: /variables \(json\)/i,
    }) as HTMLTextAreaElement;
    variables.focus();
    variables.setSelectionRange(24, 24);
    await userEvent.click(
      screen.getByRole("button", { name: /insert \{\{cursor\}\}/i })
    );
    expect(props.onVariablesChange).toHaveBeenCalledWith(
      '{ "first": 50, "after": "{{cursor}}" }'
    );
  });

  it("appends when the field hasn't had focus", async () => {
    const props = makeProps({ variables: "" });
    render(<GraphqlRequestFieldsUI {...props} />);
    await userEvent.click(
      screen.getByRole("button", { name: /insert \{\{pageNumber\}\}/i })
    );
    expect(props.onVariablesChange).toHaveBeenCalledWith('"{{pageNumber}}"');
  });

  it("inserts through the browser's editing path where it can, so undo covers it (#1220)", async () => {
    const original = document.execCommand;
    const execCommand = jest.fn(() => true);
    document.execCommand = execCommand as typeof document.execCommand;
    try {
      const props = makeProps({ variables: '{ "first": 50, "after":  }' });
      render(<GraphqlRequestFieldsUI {...props} />);
      const variables = screen.getByRole("textbox", {
        name: /variables \(json\)/i,
      }) as HTMLTextAreaElement;
      variables.focus();
      variables.setSelectionRange(24, 24);
      await userEvent.click(
        screen.getByRole("button", { name: /insert \{\{cursor\}\}/i })
      );
      // Only the inserted text goes through the command; the browser's
      // input event reports the new value, so onChange isn't called here.
      expect(execCommand).toHaveBeenCalledWith(
        "insertText",
        false,
        '"{{cursor}}"'
      );
      expect(props.onVariablesChange).not.toHaveBeenCalled();
    } finally {
      document.execCommand = original;
    }
  });
});

describe("GraphqlRequestFieldsUI — Format (#1220)", () => {
  it("formats the query", async () => {
    const props = makeProps({ query: "query { viewer { login } }" });
    render(<GraphqlRequestFieldsUI {...props} />);
    const [formatQuery] = screen.getAllByRole("button", { name: /^format/i });
    await userEvent.click(formatQuery);
    await waitFor(() =>
      expect(props.onQueryChange).toHaveBeenCalledWith(
        "query {\n  viewer {\n    login\n  }\n}"
      )
    );
  });

  it("formats the variables, keeping their placeholders", async () => {
    const props = makeProps({ variables: '{"first":50,"after":"{{cursor}}"}' });
    render(<GraphqlRequestFieldsUI {...props} />);
    const [, formatVariables] = screen.getAllByRole("button", {
      name: /^format/i,
    });
    await userEvent.click(formatVariables);
    await waitFor(() =>
      expect(props.onVariablesChange).toHaveBeenCalledWith(
        '{\n  "first": 50,\n  "after": "{{cursor}}"\n}'
      )
    );
  });

  it("lets Tab leave the query field", async () => {
    render(<GraphqlRequestFieldsUI {...makeProps()} />);
    const query = screen.getByRole("textbox", { name: /^query/i });
    query.focus();
    await userEvent.tab();
    expect(query).not.toHaveFocus();
    expect(
      screen.getAllByRole("button", { name: /^format/i })[0]
    ).toHaveFocus();
  });

  it("places the caret at once when an insert changes nothing (code review)", async () => {
    const props = makeProps({ variables: '{ "after": "{{cursor}}" }' });
    render(<GraphqlRequestFieldsUI {...props} />);
    const variables = screen.getByRole("textbox", {
      name: /variables \(json\)/i,
    }) as HTMLTextAreaElement;
    variables.focus();
    // Select the placeholder, quotes included: inserting it changes nothing.
    variables.setSelectionRange(11, 23);
    await userEvent.click(
      screen.getAllByRole("button", { name: /insert \{\{cursor\}\}/i })[0]
    );
    expect(props.onVariablesChange).not.toHaveBeenCalled();
    expect(variables.selectionStart).toBe(variables.selectionEnd);
  });
});
