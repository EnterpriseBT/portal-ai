import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { ConnectorInstanceSyncFeedbackUI } from "../components/ConnectorInstanceSyncFeedback.component";

const meta = {
  title: "Components/ConnectorInstanceSyncFeedbackUI",
  component: ConnectorInstanceSyncFeedbackUI,
  args: {
    jobStatus: "completed",
    progress: 100,
    recordCounts: { created: 2, updated: 5, unchanged: 40, deleted: 20 },
    errorMessage: null,
    onDismissResult: fn(),
  },
} satisfies Meta<typeof ConnectorInstanceSyncFeedbackUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Success: Story = { name: "Sync complete" };

const warnings = [
  {
    kind: "bounds-overflow" as const,
    regionId: "r1",
    sheet: "Q3",
    targetEntityDefinitionId: "contacts",
    targetEntityLabel: "Contacts",
    bounds: { startRow: 2, startCol: 2, endRow: 100, endCol: 6 },
    sheetLastRow: 80,
    sheetLastCol: 8,
    recordsAxis: "row" as const,
  },
  {
    kind: "sheet-missing" as const,
    regionId: "r2",
    sheet: "Q4",
    targetEntityDefinitionId: "deals",
    targetEntityLabel: "Deals",
    bounds: { startRow: 2, startCol: 2, endRow: 40, endCol: 6 },
    recordsAxis: "row" as const,
  },
];

/** #1009: the sync read past a sheet and skipped a missing one. */
export const WithReplayWarnings: Story = {
  name: "Sync complete with replay warnings (#1009)",
  args: {
    replayWarnings: warnings,
    editLayoutPlanLink: { connectorInstanceId: "ci-1" },
  },
};

/** #1458: the source was emptied, so the region's records were removed. */
export const WithEmptiedRegion: Story = {
  name: "Sync complete, a region found no records (#1458)",
  args: {
    replayWarnings: [
      {
        kind: "records-emptied" as const,
        regionId: "r1",
        sheet: "Q3",
        targetEntityDefinitionId: "contacts",
        targetEntityLabel: "Contacts",
        bounds: { startRow: 2, startCol: 2, endRow: 100, endCol: 6 },
        recordsAxis: "row" as const,
        recordsRemoved: 98,
      },
    ],
    editLayoutPlanLink: { connectorInstanceId: "ci-1" },
  },
};

/** #1009: the same, for a caller who can't modify the plan (no link). */
export const WithReplayWarningsNoLink: Story = {
  name: "Replay warnings, no edit access (#1009)",
  args: { replayWarnings: warnings, replayWarningsOmitted: 2 },
};

/** #1164: an API endpoint stopped at its page limit; the sync succeeded. */
export const Truncated: Story = {
  name: "Sync complete, stopped at a limit (#1164)",
  args: {
    recordCounts: { created: 5000, updated: 0, unchanged: 0, deleted: 0 },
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
};

/** #1308: rows sharing an ID were merged; the summary says how many and why. */
export const RepeatedIds: Story = {
  name: "Sync complete, rows with repeated IDs merged (#1308)",
  args: {
    recordCounts: {
      created: 8659,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      repeated: 16341,
    },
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
};

/** #1470: the records landed, but some the source dropped are still to go. */
export const RemovalsPending: Story = {
  name: "Sync complete, some removals still to go (#1470)",
  args: { removalsPending: true },
};
