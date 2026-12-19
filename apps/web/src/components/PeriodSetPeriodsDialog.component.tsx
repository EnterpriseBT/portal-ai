import React from "react";
import Chip from "@mui/material/Chip";

import {
  Button,
  DataTable,
  GatedButton,
  GatedIconButton,
  IconName,
  Modal,
  Stack,
  StatusMessage,
  Typography,
  type ActionGate,
  type DataTableColumn,
} from "@portalai/core/ui";

import {
  formatPeriodDate,
  formatPeriodLength,
  type PeriodLengthUnit,
} from "../utils/period-set-display.util";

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
  /** Today in the organization's timezone, `YYYY-MM-DD`: its period is
   *  marked Current, and This year returns to its year. */
  today: string;
  /** How lengths read: months for a set of months, days or weeks otherwise. */
  lengthUnit: PeriodLengthUnit;
  periods: { name: string; start: string; end: string }[];
  isLoading: boolean;
  error: string | null;
  onYearChange: (year: number) => void;
  onClose: () => void;
}

const ALLOW: ActionGate = { kind: "allow" };

/**
 * A period set's dated periods (#1350), one calendar year at a time: every
 * period that overlaps the year, so a fiscal year starting in February shows
 * in both of the calendar years it spans. The period containing today is
 * marked, and each period says how long it is.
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
  today,
  lengthUnit,
  periods,
  isLoading,
  error,
  onYearChange,
  onClose,
}) => {
  const thisYear = Number(today.slice(0, 4));
  const previousGate: ActionGate =
    year <= minYear
      ? { kind: "disable", reason: `No periods before ${minYear}` }
      : ALLOW;
  const nextGate: ActionGate =
    year >= maxYear
      ? { kind: "disable", reason: `No periods after ${maxYear}` }
      : ALLOW;
  const showThisYear =
    year !== thisYear && thisYear >= minYear && thisYear <= maxYear;

  const columns: DataTableColumn[] = [
    {
      key: "name",
      label: "Period",
      render: (value, row) => (
        <Stack direction="row" spacing={1} alignItems="center">
          <span>{String(value)}</span>
          {row.current ? (
            <Chip
              label="Current"
              size="small"
              color="primary"
              variant="outlined"
            />
          ) : null}
        </Stack>
      ),
    },
    { key: "start", label: "Starts" },
    { key: "end", label: "Ends" },
    { key: "length", label: "Length" },
  ];
  const rows = periods.map((p) => ({
    id: `${p.start}-${p.name}`,
    name: p.name,
    start: formatPeriodDate(p.start),
    end: formatPeriodDate(p.end),
    length: formatPeriodLength(p.start, p.end, lengthUnit),
    current: p.start <= today && today <= p.end,
  }));
  const count = periods.length;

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
          {showThisYear ? (
            <GatedButton
              type="button"
              size="small"
              gate={ALLOW}
              onClick={() => onYearChange(thisYear)}
            >
              This year
            </GatedButton>
          ) : null}
        </Stack>
        {error ? (
          <StatusMessage variant="error" message={error} />
        ) : (
          <StatusMessage
            loading={isLoading}
            message={
              isLoading
                ? `Loading periods in ${year}…`
                : count === 0
                  ? `No periods in ${year}.`
                  : `${count} ${count === 1 ? "period overlaps" : "periods overlap"} ${year}`
            }
          />
        )}
        {!error && !isLoading && count > 0 ? (
          <DataTable
            label={`${setName} periods in ${year}`}
            columns={columns}
            rows={rows}
          />
        ) : null}
      </Stack>
    </Modal>
  );
};
