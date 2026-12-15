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

/** #1309: a Max records sync stopped by the platform's page limit first. */
export const PlatformPageLimit: Story = {
  args: {
    truncations: [
      {
        connectorEntityId: "e3",
        entityLabel: "Feed",
        limit: "platformPages",
        value: 1000,
        pagesFetched: 1000,
        recordsImported: 38337,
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
