import type { Meta, StoryObj } from "@storybook/react";

import { SyncRepeatedIdsNoteUI } from "../components/SyncRepeatedIdsNote.component";

const meta = {
  title: "Components/SyncRepeatedIdsNoteUI",
  component: SyncRepeatedIdsNoteUI,
  args: {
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
} satisfies Meta<typeof SyncRepeatedIdsNoteUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneEndpoint: Story = {};

export const TwoEndpoints: Story = {
  args: {
    repeatedSourceIds: [
      {
        connectorEntityId: "e1",
        entityLabel: "Asteroids",
        idField: "id",
        repeated: 16341,
        fetched: 25000,
      },
      {
        connectorEntityId: "e2",
        entityLabel: "Orders",
        idField: "customer_id",
        repeated: 1,
        fetched: 2,
      },
    ],
  },
};
