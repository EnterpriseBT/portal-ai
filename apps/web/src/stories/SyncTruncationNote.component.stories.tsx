import type { Meta, StoryObj } from "@storybook/react";

import { SyncTruncationNoteUI } from "../components/SyncTruncationNote.component";

const meta = {
  title: "Components/SyncTruncationNoteUI",
  component: SyncTruncationNoteUI,
  args: {
    truncations: [
      {
        connectorEntityId: "e1",
        entityLabel: "Issues",
        limit: "maxPages",
        value: 50,
        pagesFetched: 50,
        recordsImported: 5000,
      },
    ],
  },
} satisfies Meta<typeof SyncTruncationNoteUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PageLimit: Story = {};

export const RecordLimit: Story = {
  args: {
    truncations: [
      {
        connectorEntityId: "e2",
        entityLabel: "Pull requests",
        limit: "maxRecords",
        value: 250,
        pagesFetched: 3,
        recordsImported: 250,
      },
    ],
  },
};

export const TwoEndpoints: Story = {
  args: {
    truncations: [
      {
        connectorEntityId: "e1",
        entityLabel: "Issues",
        limit: "maxPages",
        value: 50,
        pagesFetched: 50,
        recordsImported: 5000,
      },
      {
        connectorEntityId: "e2",
        entityLabel: "Pull requests",
        limit: "maxRecords",
        value: 250,
        pagesFetched: 3,
        recordsImported: 250,
      },
    ],
  },
};
