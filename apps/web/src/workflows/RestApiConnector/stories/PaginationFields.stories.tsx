import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { PaginationFieldsUI } from "../PaginationFields.component";
import type { PaginationFieldsUIProps } from "../PaginationFields.component";
import {
  EMPTY_PAGINATION_DRAFT,
  validatePaginationLimits,
  validateRelayDraft,
  type PaginationDraft,
} from "../utils/rest-api-validation.util";

/** Holds the draft so a strategy switch, a toggle or a typed limit works. */
function Interactive(args: PaginationFieldsUIProps) {
  const [draft, setDraft] = useState<PaginationDraft>(args.draft);
  const [touched, setTouched] = useState<Record<string, boolean>>(args.touched);
  const errors = {
    ...validatePaginationLimits(draft),
    ...validateRelayDraft(draft),
    ...args.errors,
  };
  return (
    <div style={{ maxWidth: 640 }}>
      <PaginationFieldsUI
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
      />
    </div>
  );
}

const meta = {
  title: "Workflows/RestApiConnector/PaginationFields",
  component: PaginationFieldsUI,
  render: (args) => <Interactive {...args} />,
  args: {
    draft: EMPTY_PAGINATION_DRAFT,
    onChange: fn(),
    onBlur: fn(),
    errors: {},
    touched: {},
    graphql: false,
  },
} satisfies Meta<typeof PaginationFieldsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

const draft = (over: Partial<PaginationDraft>): PaginationDraft => ({
  ...EMPTY_PAGINATION_DRAFT,
  ...over,
});

/** Single page: only Max records applies. */
export const None: Story = {};

export const PageStyle: Story = {
  args: {
    draft: draft({ strategy: "pageOffset", param: "page", pageSize: 100 }),
  },
};

export const OffsetStyle: Story = {
  args: {
    draft: draft({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSize: 1000,
      pageSizeParam: "resultRecordCount",
      startPage: 0,
    }),
  },
};

export const Cursor: Story = {
  args: {
    draft: draft({ strategy: "cursor", cursorResponsePath: "meta.next" }),
  },
};

export const LinkHeader: Story = {
  args: { draft: draft({ strategy: "linkHeader" }) },
};

export const LinkBody: Story = {
  args: { draft: draft({ strategy: "linkBody", nextUrlPath: "links.next" }) },
};

/** #1164: a GraphQL endpoint offers None and Relay only. */
export const Relay: Story = {
  args: {
    graphql: true,
    draft: draft({
      strategy: "relay",
      pageInfoPath: "data.repository.issues.pageInfo",
    }),
  },
};

export const RelaySplitPaths: Story = {
  args: {
    graphql: true,
    draft: draft({
      strategy: "relay",
      splitRelayPaths: true,
      hasNextPagePath: "data.search.pageInfo.hasNextPage",
      endCursorPath: "data.search.pageInfo.endCursor",
    }),
  },
};

/** #1164: both limits set; the sync stops at whichever comes first. */
export const WithLimits: Story = {
  args: {
    draft: draft({
      strategy: "cursor",
      cursorResponsePath: "meta.next",
      maxPages: "50",
      maxRecords: "5000",
    }),
  },
};

/** #1164: a limit over the platform ceiling, shown as on a failed save. */
export const LimitAboveCeiling: Story = {
  args: {
    draft: draft({
      strategy: "linkHeader",
      maxPages: "5000",
      maxRecords: "abc",
    }),
    touched: { maxPages: true, maxRecords: true },
  },
};
