import React from "react";
import type { Meta, StoryObj } from "@storybook/react";
import Box from "@mui/material/Box";

import { DataTable, type DataTableColumn } from "../ui/DataTable";
import { BulkActionBar } from "../ui/BulkActionBar";
import { GatedButton } from "../ui/GatedButton";
import { SelectAllMatchingBanner } from "../ui/SelectAllMatchingBanner";
import type { ActionGate } from "../ui/ActionGate";
import { Icon, IconName } from "../ui/Icon";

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

/** Stands in for starting a job: resolves after 2s, so Starting… shows. */
const startAction = (name: string, count: number) =>
  new Promise<void>((resolve) => {
    console.log(name, count);
    setTimeout(resolve, 2000);
  });

interface DemoArgs {
  initialIds: string[];
  initialAllMatching: boolean;
  deleteGate: ActionGate;
  editGate: ActionGate;
  withExportSlot: boolean;
  /** Extra mock actions, to see how the bar holds many. */
  withMockActions: boolean;
}

/**
 * Made-up actions, none of them real: they show the bar holding whatever a
 * page renders, with different icons, gates and colours.
 */
const MOCK_ACTIONS: Array<{
  label: string;
  icon: IconName;
  gate: ActionGate;
  color?: "error" | "warning";
}> = [
  { label: "Add tag", icon: IconName.Label, gate: { kind: "allow" } },
  { label: "Add to group", icon: IconName.Layers, gate: { kind: "allow" } },
  { label: "Revalidate", icon: IconName.Refresh, gate: { kind: "allow" } },
  { label: "Pin", icon: IconName.PushPin, gate: { kind: "allow" } },
  {
    label: "Geocode",
    icon: IconName.SatelliteAlt,
    gate: { kind: "disable", reason: "Geocoding is running on this entity." },
  },
  { label: "Send to webhook", icon: IconName.Send, gate: { kind: "allow" } },
  {
    label: "Archive",
    icon: IconName.Block,
    gate: { kind: "allow" },
    color: "warning",
  },
  { label: "Change owner", icon: IconName.Person, gate: { kind: "hide" } },
];

const meta = {
  title: "Components/BulkActionBar",
  parameters: { layout: "padded" },
  args: {
    initialIds: [],
    initialAllMatching: false,
    deleteGate: { kind: "allow" },
    editGate: { kind: "allow" },
    withExportSlot: true,
    withMockActions: false,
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
    return (
      <Box>
        <BulkActionBar count={count} allMatching={allMatching} onClear={clear}>
          {(bar) => (
            <>
              <GatedButton
                size="small"
                variant="outlined"
                startIcon={<Icon name={IconName.Edit} fontSize="small" />}
                gate={bar.gate(args.editGate)}
                onClick={bar.run(() => startAction("Edit", bar.count))}
              >
                Edit
              </GatedButton>
              <GatedButton
                size="small"
                variant="outlined"
                color="error"
                startIcon={<Icon name={IconName.Delete} fontSize="small" />}
                gate={bar.gate(args.deleteGate)}
                onClick={bar.run(() => startAction("Delete", bar.count))}
              >
                Delete
              </GatedButton>
              {args.withExportSlot && (
                <GatedButton
                  size="small"
                  variant="outlined"
                  gate={bar.gate()}
                  onClick={bar.run(() => startAction("Export", bar.count))}
                >
                  Export selected
                </GatedButton>
              )}
              {args.withMockActions &&
                MOCK_ACTIONS.map((a) => (
                  <GatedButton
                    key={a.label}
                    size="small"
                    variant="outlined"
                    color={a.color}
                    startIcon={<Icon name={a.icon} fontSize="small" />}
                    gate={bar.gate(a.gate)}
                    onClick={bar.run(() => startAction(a.label, bar.count))}
                  >
                    {a.label}
                  </GatedButton>
                ))}
            </>
          )}
        </BulkActionBar>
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

/** Click any action: every action reads Starting… for 2s, as while a job starts. */
export const Starting: Story = {
  args: { initialIds: ["rec-1", "rec-2", "rec-3"] },
};

/**
 * Many made-up actions (Add tag, Revalidate, Archive…) beside the real ones:
 * the bar wraps them, Geocode shows a disabled reason, and Change owner is
 * hidden by its gate. Click one to see every action read Starting….
 */
export const ManyActions: Story = {
  args: { initialIds: ["rec-1", "rec-2", "rec-3"], withMockActions: true },
};
