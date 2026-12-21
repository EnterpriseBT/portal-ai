import React, { useEffect, useState } from "react";

import { Chip, CircularProgress } from "@mui/material";

import {
  Box,
  Button,
  DataTable,
  Modal,
  Stack,
  type DataTableColumn,
} from "@portalai/core/ui";
import type { ToolUsageLedgerEntry } from "@portalai/core/models";
import type { UsageLedgerListRequestQuery } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import {
  PaginationToolbar,
  usePagination,
  type PaginationToolbarProps,
} from "./PaginationToolbar.component";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { timeColumn } from "../utils/time-column.util";

// ── Columns ────────────────────────────────────────────────────────────

const monospace = (value: unknown) => (
  <span style={{ fontFamily: "monospace", fontSize: "0.8125rem" }}>
    {String(value ?? "")}
  </span>
);

/** Sortable keys mirror the endpoint's allow-map: created | units | toolName. */
const ledgerColumns = (zone: DisplayZone): DataTableColumn[] => [
  { key: "toolName", label: "Tool", sortable: true, render: monospace },
  {
    key: "costClass",
    label: "Class",
    render: (value) => (
      <Chip size="small" variant="outlined" label={String(value)} />
    ),
  },
  { key: "units", label: "Units", sortable: true },
  timeColumn("created", "When", zone, { sortable: true }),
  { key: "userId", label: "Who", render: monospace },
];

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface UsageLedgerDialogUIProps {
  open: boolean;
  onClose: () => void;
  entries: ToolUsageLedgerEntry[];
  /** Search / filters / sort / page controls — from `usePagination`. */
  toolbarProps: PaginationToolbarProps;
  sortBy: string;
  sortOrder: "asc" | "desc";
  onSort: (column: string) => void;
  isLoading?: boolean;
  /** The zone the When column shows in, named in its header (#1407). */
  zone: DisplayZone;
}

export const UsageLedgerDialogUI: React.FC<UsageLedgerDialogUIProps> = ({
  zone,
  open,
  onClose,
  entries,
  toolbarProps,
  sortBy,
  sortOrder,
  onSort,
  isLoading = false,
}) => {
  // The dialog's first field gets focus (Form & Dialog Pattern). The toolbar
  // no longer focuses itself, since on a page that took focus from the h1
  // (#988).
  const searchRef = useDialogAutoFocus(open);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Itemized usage"
      maxWidth="md"
      fullWidth
      actions={
        <Button type="button" variant="outlined" onClick={onClose}>
          Close
        </Button>
      }
    >
      {/* pt clears the filter-count badge: it protrudes above the toolbar's
        buttons, and DialogContent's zeroed top padding (title present)
        would otherwise clip it at the scroll boundary. */}
      <Stack spacing={2} sx={{ pt: 1.5 }}>
        <PaginationToolbar {...toolbarProps} searchInputRef={searchRef} />
        {isLoading ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
            <CircularProgress aria-label="Loading usage ledger" />
          </Box>
        ) : (
          <DataTable
            label="Usage ledger"
            columns={ledgerColumns(zone)}
            rows={entries as unknown as Record<string, unknown>[]}
            sortColumn={sortBy}
            sortDirection={sortOrder}
            onSort={onSort}
            emptyMessage="No charged tool calls match the current filters."
          />
        )}
      </Stack>
    </Modal>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface UsageLedgerDialogProps {
  open: boolean;
  onClose: () => void;
  /** The current billing period — the dialog's default filter. */
  defaultPeriodId?: string;
}

export const UsageLedgerDialog: React.FC<UsageLedgerDialogProps> = ({
  open,
  onClose,
  defaultPeriodId,
}) => {
  const zone = useViewerTimeZone();
  const pagination = usePagination({
    sortFields: [
      { field: "created", label: "When" },
      { field: "units", label: "Units" },
      { field: "toolName", label: "Tool" },
    ],
    defaultSortBy: "created",
    defaultSortOrder: "desc",
    limit: 10,
    filters: [
      {
        type: "text",
        field: "periodId",
        label: "Period",
        placeholder: "e.g. 2026-07",
        defaultValue: defaultPeriodId ? [defaultPeriodId] : [],
      },
      {
        type: "text",
        field: "toolName",
        label: "Tool",
        placeholder: "exact tool name",
      },
    ],
  });

  // Rewind to the first page whenever the dialog reopens — the
  // "adjust state during render" pattern (not an effect).
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) pagination.setOffset(0);
  }

  const ledgerQuery = sdk.organizations.usageLedger(
    pagination.queryParams as UsageLedgerListRequestQuery,
    { enabled: open }
  );

  // Feed the response total back into the toolbar's page controls.
  const total = ledgerQuery.data?.total;
  const { setTotal } = pagination;
  useEffect(() => {
    if (total !== undefined) setTotal(total);
  }, [total, setTotal]);

  const handleSort = (column: string) => {
    if (pagination.sortBy === column) {
      pagination.toggleSortOrder();
    } else {
      pagination.setSortBy(column);
    }
  };

  return (
    <UsageLedgerDialogUI
      zone={zone}
      open={open}
      onClose={onClose}
      entries={ledgerQuery.data?.entries ?? []}
      toolbarProps={pagination.toolbarProps}
      sortBy={pagination.sortBy}
      sortOrder={pagination.sortOrder}
      onSort={handleSort}
      isLoading={ledgerQuery.isLoading}
    />
  );
};
