import type { Meta, StoryObj } from "@storybook/react";

import { SyncResultSummaryUI } from "../components/SyncResultSummary.component";

const meta = {
  title: "Components/SyncResultSummaryUI",
  component: SyncResultSummaryUI,
  args: {
    truncations: [
      {
        connectorEntityId: "e1",
        entityLabel: "Asteroids",
        limit: "maxRecords",
        value: 25000,
        pagesFetched: 634,
        recordsImported: 25000,
      },
    ],
    repeatedSourceIds: [
      {
        connectorEntityId: "e1",
        entityLabel: "Asteroids",
        idField: "id",
        repeated: 16341,
        fetched: 25000,
      },
    ],
  },
} satisfies Meta<typeof SyncResultSummaryUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LimitAndRepeatedIds: Story = {};

export const RepeatedIdsOnly: Story = { args: { truncations: [] } };
