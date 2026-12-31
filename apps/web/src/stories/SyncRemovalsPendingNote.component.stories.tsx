import type { Meta, StoryObj } from "@storybook/react";

import { SyncRemovalsPendingNoteUI } from "../components/SyncRemovalsPendingNote.component";

const meta = {
  title: "Components/SyncRemovalsPendingNoteUI",
  component: SyncRemovalsPendingNoteUI,
} satisfies Meta<typeof SyncRemovalsPendingNoteUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
