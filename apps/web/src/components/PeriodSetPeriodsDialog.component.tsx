import React from "react";

import {
  Button,
  CircularProgress,
  DataTable,
  GatedIconButton,
  IconName,
  Modal,
  Stack,
  StatusMessage,
  Typography,
  type ActionGate,
  type DataTableColumn,
} from "@portalai/core/ui";

import { formatPeriodDate } from "../utils/period-set-display.util";

export interface PeriodSetPeriodsDialogUIProps {
  open: boolean;
  setName: string;
  /** How the set divides time, as the Calendar tab describes it. */
  description: string;
  /** The calendar year whose overlapping periods are shown. */
  year: number;
  /** The years the set has periods in. */
  minYear: number;
  maxYear: number;
  periods: { name: string; start: string; end: string }[];
  isLoading: boolean;
  error: string | null;
  onYearChange: (year: number) => void;
  onClose: () => void;
}

const COLUMNS: DataTableColumn[] = [
  { key: "name", label: "Period" },
  { key: "start", label: "Starts" },
  { key: "end", label: "Ends" },
];

/**
 * A period set's dated periods (#1350), one calendar year at a time: every
 * period that overlaps the year, so a fiscal year starting in February shows
 * in both of the calendar years it spans.
 */
export const PeriodSetPeriodsDialogUI: React.FC<
  PeriodSetPeriodsDialogUIProps
> = ({
  open,
  setName,
  description,
  year,
  minYear,
  maxYear,
  periods,
  isLoading,
  error,
  onYearChange,
  onClose,
}) => {
  const previousGate: ActionGate =
    year <= minYear
      ? { kind: "disable", reason: `No periods before ${minYear}` }
      : { kind: "allow" };
  const nextGate: ActionGate =
    year >= maxYear
      ? { kind: "disable", reason: `No periods after ${maxYear}` }
      : { kind: "allow" };
  const rows = periods.map((p) => ({
    id: `${p.start}-${p.name}`,
    name: p.name,
    start: formatPeriodDate(p.start),
    end: formatPeriodDate(p.end),
  }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${setName} periods`}
      maxWidth="sm"
      fullWidth
      actions={
        <Button type="button" variant="outlined" onClick={onClose}>
          Close
        </Button>
      }
    >
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {description}
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <GatedIconButton
            size="small"
            aria-label="Previous year"
            gate={previousGate}
            onClick={() => onYearChange(year - 1)}
            icon={IconName.KeyboardArrowLeft}
          />
          <Typography variant="subtitle1">{year}</Typography>
          <GatedIconButton
            size="small"
            aria-label="Next year"
            gate={nextGate}
            onClick={() => onYearChange(year + 1)}
            icon={IconName.KeyboardArrowRight}
          />
        </Stack>
        {error ? (
          <StatusMessage variant="error" message={error} />
        ) : isLoading ? (
          <Stack alignItems="center">
            <CircularProgress aria-label="Loading periods" />
          </Stack>
        ) : (
          <DataTable
            label={`${setName} periods in ${year}`}
            columns={COLUMNS}
            rows={rows}
            emptyMessage={`No periods in ${year}.`}
          />
        )}
      </Stack>
    </Modal>
  );
};
