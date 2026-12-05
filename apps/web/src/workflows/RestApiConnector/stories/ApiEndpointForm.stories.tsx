import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  ApiEndpointFormUI,
  EMPTY_DRAFT,
  type ApiEndpointFormUIProps,
  type EndpointDraft,
} from "../ApiEndpointForm.component";
import {
  EMPTY_PAGINATION_DRAFT,
  validateEndpoint,
} from "../utils/rest-api-validation.util";

/**
 * Holds the draft and touched state as the container does, so switching
 * the method or strategy and typing behave as in the app. No requests:
 * Preview and Suggest are inert here.
 */
function Interactive(args: ApiEndpointFormUIProps) {
  const [draft, setDraft] = useState<EndpointDraft>(args.draft);
  const [touched, setTouched] = useState<Record<string, boolean>>(args.touched);
  const errors = validateEndpoint(draft);
  return (
    <ApiEndpointFormUI
      {...args}
      draft={draft}
      errors={errors}
      touched={touched}
      onChange={(field, value) => {
        setDraft((d) => ({ ...d, [field]: value }));
        args.onChange(field, value);
      }}
      onBlur={(field) => {
        setTouched((t) => ({ ...t, [field]: true }));
        args.onBlur(field);
      }}
      onSubmit={() => {
        setTouched(
          Object.fromEntries(
            [...Object.keys(draft), ...Object.keys(draft.pagination)].map(
              (k) => [k, true]
            )
          )
        );
        args.onSubmit();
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
  title: "Workflows/RestApiConnector/ApiEndpointForm",
  component: ApiEndpointFormUI,
  render: (args) => <Interactive {...args} />,
  args: {
    open: true,
    draft: {
      ...EMPTY_DRAFT,
      key: "users",
      label: "Users",
      path: "/users",
    },
    onChange: fn(),
    onBlur: fn(),
    onParamKeyBlur: fn(),
    onParamValueBlur: fn(),
    onPathPaste: fn(),
    onSubmit: fn(),
    onClose: fn(),
    errors: {},
    touched: {},
    isEditing: false,
    extractionMode: "recordsPath",
    onExtractionModeChange: fn(),
    previewResponse: null,
    previewTruncated: false,
    previewLoading: false,
    previewError: null,
    onPreview: fn(),
    promptHint: "",
    onPromptHintChange: fn(),
    onSuggest: fn(),
    isSuggesting: false,
    suggestServerError: null,
    suggestionWarning: null,
  },
} satisfies Meta<typeof ApiEndpointFormUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Get: Story = {};

export const Post: Story = {
  args: {
    draft: {
      ...EMPTY_DRAFT,
      key: "search",
      label: "Search",
      path: "/search",
      method: "POST",
      bodyTemplate: '{ "query": "*", "page": {{pageNumber}} }',
    },
  },
};

/** #1164: GraphQL replaces the body template with a query and variables. */
export const GraphQL: Story = {
  args: {
    draft: {
      ...EMPTY_DRAFT,
      key: "issues",
      label: "Issues",
      path: "/graphql",
      method: "GRAPHQL",
      recordsPath: "data.repository.issues.nodes",
      graphqlQuery: QUERY,
      graphqlVariables: '{ "first": 50 }',
    },
  },
};

export const GraphQLWithRelay: Story = {
  args: {
    draft: {
      ...EMPTY_DRAFT,
      key: "issues",
      label: "Issues",
      path: "/graphql",
      method: "GRAPHQL",
      recordsPath: "data.repository.issues.nodes",
      graphqlQuery: QUERY,
      pagination: {
        ...EMPTY_PAGINATION_DRAFT,
        strategy: "relay",
        pageInfoPath: "data.repository.issues.pageInfo",
        maxPages: "20",
      },
    },
  },
};

/** Variables that aren't JSON, as shown after a Save. */
export const GraphQLInvalidVariables: Story = {
  args: {
    draft: {
      ...EMPTY_DRAFT,
      key: "issues",
      label: "Issues",
      path: "/graphql",
      method: "GRAPHQL",
      recordsPath: "data.repository.issues.nodes",
      graphqlQuery: QUERY,
      graphqlVariables: "{ first: 50, after: {{cursor}} }",
    },
    touched: { graphqlVariables: true },
  },
};
