import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { GraphqlRequestFieldsUI } from "../GraphqlRequestFields.component";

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
