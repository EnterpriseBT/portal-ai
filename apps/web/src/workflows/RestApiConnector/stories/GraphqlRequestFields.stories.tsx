import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  GraphqlRequestFieldsUI,
  type GraphqlRequestFieldsUIProps,
} from "../GraphqlRequestFields.component";

/** Holds the text, so typing and the placeholder chips work. */
function Interactive(args: GraphqlRequestFieldsUIProps) {
  const [query, setQuery] = useState(args.query);
  const [variables, setVariables] = useState(args.variables);
  return (
    <GraphqlRequestFieldsUI
      {...args}
      query={query}
      variables={variables}
      onQueryChange={(value) => {
        setQuery(value);
        args.onQueryChange(value);
      }}
      onVariablesChange={(value) => {
        setVariables(value);
        args.onVariablesChange(value);
      }}
    />
  );
}

const QUERY = `query($after: String) {
  repository(owner: "octocat", name: "hello-world") {
    issues(first: 50, after: $after) {
      nodes { id number title state }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const meta = {
  title: "Workflows/RestApiConnector/GraphqlRequestFields",
  component: GraphqlRequestFieldsUI,
  render: (args) => <Interactive {...args} />,
  args: {
    query: "",
    variables: "",
    onQueryChange: fn(),
    onVariablesChange: fn(),
    onQueryBlur: fn(),
    onVariablesBlur: fn(),
  },
  decorators: [(Story) => <div style={{ maxWidth: 640 }}>{Story()}</div>],
} satisfies Meta<typeof GraphqlRequestFieldsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Filled: Story = {
  args: { query: QUERY, variables: '{ "first": 50 }' },
};

export const VariablesError: Story = {
  args: {
    query: QUERY,
    variables: "{ first: 50 }",
    variablesError: "Variables must be valid JSON.",
    variablesTouched: true,
  },
};

export const MissingQuery: Story = {
  args: {
    queryError: "Enter a GraphQL query.",
    queryTouched: true,
  },
};

/** #1220: press Format on each field (or Shift+Alt+F in it). */
export const Minified: Story = {
  args: {
    query:
      'query($after: String) { # one page of issues\n repository(owner: "octocat", name: "hello-world") { issues(first: 50, after: $after) { nodes { id title } pageInfo { hasNextPage endCursor } } } }',
    variables: '{"first":50,"after":"{{cursor}}"}',
  },
};
