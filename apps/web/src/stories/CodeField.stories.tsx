import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  CodeFieldUI,
  type CodeFieldUIProps,
} from "../components/CodeField.component";
import type { FormatResult } from "../utils/code-format.util";

/** Holds the text, so typing, Format and undo work. */
function Interactive(args: CodeFieldUIProps) {
  const [value, setValue] = useState(args.value);
  return (
    <CodeFieldUI
      {...args}
      value={value}
      onChange={(next) => {
        setValue(next);
        args.onChange(next);
      }}
    />
  );
}

const meta: Meta<typeof CodeFieldUI> = {
  title: "Components/CodeField",
  component: CodeFieldUI,
  render: (args) => <Interactive {...args} />,
  args: {
    label: "Variables (JSON)",
    language: "json",
    minRows: 3,
    copyable: true,
    onChange: fn(),
    helperText: "Press Format or Shift+Alt+F to lay it out.",
  },
};
export default meta;

type Story = StoryObj<typeof CodeFieldUI>;

export const JsonUnformatted: Story = {
  args: {
    value:
      '{"first":50,"after":"{{cursor}}","filter":{"state":"OPEN","labels":["bug","p1"]},"big":12345678901234567890}',
  },
};

export const JsonFormatted: Story = {
  args: {
    value:
      '{\n  "first": 50,\n  "after": "{{cursor}}",\n  "filter": {\n    "state": "OPEN"\n  }\n}',
  },
};

export const TemplateWithUnquotedPlaceholder: Story = {
  args: {
    label: undefined,
    "aria-label": "Body template",
    language: "json-template",
    value: '{"page":{{pageNumber}},"size":50,"cursor":"{{cursor}}"}',
    helperText: undefined,
  },
};

export const InvalidJson: Story = {
  name: "Invalid JSON (press Format)",
  args: { value: '{\n  "first": 50\n  "after": "{{cursor}}"\n}' },
};

export const WithFieldError: Story = {
  args: {
    value: '{"first":"fifty"}',
    error: true,
    helperText: "first must be a number.",
  },
};

export const Formatting: Story = {
  name: "Formatting (never finishes)",
  args: {
    value: '{"first":50}',
    format: () => new Promise<FormatResult>(() => {}),
  },
};

export const ReadOnly: Story = {
  args: { value: '{\n  "first": 50\n}', readOnly: true },
};

export const Disabled: Story = {
  args: { value: '{"first":50}', disabled: true },
};

export const Large: Story = {
  name: "Large (60,000 characters, plain)",
  args: {
    value: JSON.stringify(
      Array.from({ length: 2100 }, (_, i) => ({ id: i, name: `row ${i}` }))
    ),
    minRows: 8,
  },
};

export const GraphqlUnformatted: Story = {
  args: {
    label: "Query",
    language: "graphql",
    minRows: 6,
    value:
      'query($after: String) { # one page of issues\n repository(owner: "octocat", name: "hello-world") { issues(first: 50, after: $after) { nodes { id number title } pageInfo { hasNextPage endCursor } } } }',
  },
};

export const GraphqlInvalid: Story = {
  name: "GraphQL invalid (press Format)",
  args: {
    label: "Query",
    language: "graphql",
    minRows: 6,
    value: "query {\n  viewer {\n    login\n}",
  },
};

export const SqlUnformatted: Story = {
  args: {
    label: "SQL filter",
    language: "sql",
    value:
      "(region = 'west' or region = 'east') and amount >= 1000 and name ilike '%acme  inc%' and not archived",
    helperText: "A condition over this entity's columns, e.g. amount > cost",
  },
};

export const SqlReadOnly: Story = {
  args: {
    label: "SQL filter",
    language: "sql",
    readOnly: true,
    value: "amount > cost\nand status = 'open'",
  },
};
