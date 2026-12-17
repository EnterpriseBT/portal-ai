import React from "react";
import type { Meta, StoryObj } from "@storybook/react";
import Box from "@mui/material/Box";

import { DataTable, type DataTableColumn } from "../ui/DataTable";
import { BulkActionBar, type BulkActionBarItem } from "../ui/BulkActionBar";
import { SelectAllMatchingBanner } from "../ui/SelectAllMatchingBanner";
import type { ActionGate } from "../ui/ActionGate";
import { IconName } from "../ui/Icon";

// #1304: a records table with selection, the bulk-action bar and the
// "select all matching" banner, as a page wires them. Selection state lives
// in the story, as it lives in the page.

const columns: DataTableColumn[] = [
  { key: "name", label: "Customer" },
  { key: "region", label: "Region" },
  {
    key: "arr",
    label: "ARR",
    format: (v) => `$${Number(v).toLocaleString("en-US")}`,
  },
];

const rows = Array.from({ length: 10 }, (_, i) => ({
  id: `rec-${i + 1}`,
  name: [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
    "Hooli",
    "Stark",
    "Wayne",
    "Wonka",
    "Tyrell",
    "Cyberdyne",
  ][i],
  region: i % 3 === 0 ? "" : ["North America", "EMEA", "APAC"][i % 3],
  arr: 12000 + i * 3500,
}));

const TOTAL_MATCHING = 12408;

interface DemoArgs {
  initialIds: string[];
  initialAllMatching: boolean;
  deleteGate: ActionGate;
  editGate: ActionGate;
  pending: boolean;
  withExportSlot: boolean;
}

const meta = {
  title: "Components/BulkActionBar",
  parameters: { layout: "padded" },
  args: {
    initialIds: [],
    initialAllMatching: false,
    deleteGate: { kind: "allow" },
    editGate: { kind: "allow" },
    pending: false,
    withExportSlot: true,
  },
  render: function Render(args: DemoArgs) {
    const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(
      new Set(args.initialIds)
    );
    const [allMatching, setAllMatching] = React.useState(
      args.initialAllMatching
    );
    const pageAllSelected =
      allMatching || rows.every((r) => selectedIds.has(r.id));
    const count = allMatching ? TOTAL_MATCHING : selectedIds.size;
    const clear = () => {
      setSelectedIds(new Set());
      setAllMatching(false);
    };
    const actions: BulkActionBarItem[] = [
      {
        id: "edit",
        label: "Edit",
        icon: IconName.Edit,
        gate: args.editGate,
        onSelect: () => console.log("Edit", count),
      },
      {
        id: "delete",
        label: "Delete",
        color: "error",
        icon: IconName.Delete,
        gate: args.deleteGate,
        onSelect: () => console.log("Delete", count),
      },
    ];
    return (
      <Box>
        <BulkActionBar
          count={count}
          allMatching={allMatching}
          actions={actions}
          pending={args.pending}
          onClear={clear}
          trailing={
            args.withExportSlot ? (
              <Box
                component="span"
                sx={{ color: "text.secondary", typography: "body2" }}
              >
                (Export selected slot, #912)
              </Box>
            ) : undefined
          }
        />
        {pageAllSelected && count > 0 && (
          <SelectAllMatchingBanner
            pageCount={rows.length}
            totalMatching={TOTAL_MATCHING}
            allMatching={allMatching}
            onSelectAllMatching={() => setAllMatching(true)}
            onClear={clear}
          />
        )}
        <DataTable
          label="Customers"
          columns={columns}
          rows={rows}
          getRowId={(r) => String(r.id)}
          rowSelectLabel={(r) => `Select ${r.name}`}
          selection={{
            selectedIds,
            allMatching,
            onChange: (next) => {
              setSelectedIds(next.selectedIds);
              setAllMatching(next.allMatching);
            },
          }}
        />
      </Box>
    );
  },
} satisfies Meta<DemoArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NothingSelected: Story = {};

export const SomeSelected: Story = {
  args: { initialIds: ["rec-2", "rec-5", "rec-6"] },
};

export const WholePageSelected: Story = {
  args: { initialIds: rows.map((r) => r.id) },
};

export const AllMatchingSelected: Story = {
  args: { initialAllMatching: true },
};

export const DisabledByPermission: Story = {
  args: {
    initialIds: ["rec-1", "rec-2"],
    deleteGate: {
      kind: "disable",
      reason: "Ask for access to change records in this entity.",
    },
    editGate: {
      kind: "disable",
      reason: "Ask for access to change records in this entity.",
    },
  },
};

export const DisabledByLock: Story = {
  args: {
    initialIds: ["rec-1", "rec-2"],
    deleteGate: {
      kind: "disable",
      reason: "An import is running on this entity.",
    },
    editGate: {
      kind: "disable",
      reason: "An import is running on this entity.",
    },
  },
};

export const Starting: Story = {
  args: { initialIds: ["rec-1", "rec-2", "rec-3"], pending: true },
};
