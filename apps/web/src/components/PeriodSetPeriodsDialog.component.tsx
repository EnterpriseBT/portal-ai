import React, { useMemo, useState } from "react";
import Chip from "@mui/material/Chip";

import type { PeriodSetDefinition } from "@portalai/core/models";
import {
  Button,
  DataTable,
  CalendarDateText,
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
import { generatePeriods } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { serverErrorMessage } from "../utils/permission-denied.util";
import {
  formatPeriodLength,
  periodLengthUnit,
  periodsInYear,
  type PeriodLengthUnit,
  type PeriodSpan,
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
    // #1407: calendar dates, never converted or zone-labelled.
    {
      key: "start",
      label: "Starts",
      render: (value) => <CalendarDateText value={String(value)} />,
    },
    {
      key: "end",
      label: "Ends",
      render: (value) => <CalendarDateText value={String(value)} />,
    },
    { key: "length", label: "Length" },
  ];
  const rows = periods.map((p) => ({
    id: `${p.start}-${p.name}`,
    name: p.name,
    start: p.start,
    end: p.end,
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

/** The set whose periods are shown: a stored set (with an id) or a
 *  built-in, computed here since built-ins aren't stored. */
export interface PeriodsTarget {
  id: string | null;
  key: string;
  name: string;
  description: string;
  definition: PeriodSetDefinition;
  span: PeriodSpan;
}

export interface PeriodSetPeriodsDialogProps {
  open: boolean;
  target: PeriodsTarget | null;
  /** Today in the organization's timezone, `YYYY-MM-DD`. */
  today: string;
  onClose: () => void;
}

const yearOf = (date: string | null, fallback: number) =>
  date ? Number(date.slice(0, 4)) : fallback;

/** Reads a set's periods a calendar year at a time (#1350): a stored set's
 *  from the API, a built-in's from the generator. Opens on today's year, or
 *  the nearest year the set has periods in. */
export const PeriodSetPeriodsDialog: React.FC<PeriodSetPeriodsDialogProps> = ({
  open,
  target,
  today,
  onClose,
}) => {
  const thisYear = Number(today.slice(0, 4));
  const minYear = yearOf(target?.span.firstStart ?? null, thisYear);
  const maxYear = yearOf(target?.span.lastEnd ?? null, thisYear);
  const startYear = Math.min(Math.max(thisYear, minYear), maxYear);
  const [year, setYear] = useState(startYear);
  const seedKey = open && target ? target.key : null;
  const [seededFor, setSeededFor] = useState(seedKey);
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    setYear(startYear);
  }

  const stored = sdk.periodSets.periods(
    target?.id ?? "",
    { from: `${year}-01-01`, to: `${year}-12-31` },
    { enabled: open && !!target?.id }
  );
  const builtinDefinition = target && !target.id ? target.definition : null;
  const builtinPeriods = useMemo(
    () => (builtinDefinition ? generatePeriods(builtinDefinition, null) : []),
    [builtinDefinition]
  );
  const periods = target?.id
    ? (stored.data?.periods ?? [])
    : periodsInYear(builtinPeriods, year);

  return (
    <PeriodSetPeriodsDialogUI
      open={open && !!target}
      setName={target?.name ?? ""}
      description={target?.description ?? ""}
      year={year}
      minYear={minYear}
      maxYear={maxYear}
      today={today}
      lengthUnit={target ? periodLengthUnit(target.definition) : "days"}
      periods={periods}
      isLoading={!!target?.id && stored.isLoading}
      error={
        target?.id && stored.error
          ? serverErrorMessage(stored.error, "The periods couldn't be loaded.")
          : null
      }
      onYearChange={setYear}
      onClose={onClose}
    />
  );
};
