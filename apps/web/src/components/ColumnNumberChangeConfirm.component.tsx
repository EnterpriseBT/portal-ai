import React from "react";

import { formatNumber } from "@portalai/core/utils";
import {
  CircularProgress,
  GatedButton,
  Stack,
  Typography,
  pendingGate,
} from "@portalai/core/ui";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";

/** A change from one value to another; `null` reads as "none" / "exact". */
export interface NumberSettingChange<T> {
  from: T | null;
  to: T | null;
}

/** What uses the column: the entities mapping it and their records. */
export interface ColumnUsage {
  entities: number;
  records: number;
}

export interface ColumnNumberChangeConfirmUIProps {
  /** The unit labels before and after ("USD", "sq ft"), when it changes. */
  unitChange?: NumberSettingChange<string> | null;
  /** The decimal places before and after, when they change. */
  scaleChange?: NumberSettingChange<number> | null;
  /** What uses the column; null while it's being counted. */
  usage: ColumnUsage | null;
  onConfirm: () => void;
  pending?: boolean;
}

const count = (n: number) => formatNumber(n, { scale: 0, unit: null });
const plural = (n: number, one: string, many: string) =>
  `${count(n)} ${n === 1 ? one : many}`;
const unitName = (label: string | null) => label ?? "no unit";
/** "100 USD", or a bare "100" where there is no unit. */
const example = (label: string | null) => (label ? `100 ${label}` : "100");
const placesName = (scale: number | null) =>
  scale === null ? "exact" : plural(scale, "place", "places");

/**
 * Asks before a number column's unit or decimal places change (#1349),
 * because the column definition reaches every entity that maps it. A unit
 * change relabels the stored values and never converts them; a change of
 * places re-checks them from their source.
 */
export const ColumnNumberChangeConfirmUI: React.FC<
  ColumnNumberChangeConfirmUIProps
> = ({ unitChange, scaleChange, usage, onConfirm, pending = false }) => (
  <Alert
    severity="warning"
    action={
      <GatedButton
        type="button"
        size="small"
        variant="contained"
        onClick={onConfirm}
        gate={pendingGate(pending)}
      >
        Confirm &amp; Save
      </GatedButton>
    }
  >
    <AlertTitle>This changes the column everywhere it&rsquo;s used</AlertTitle>
    <Stack spacing={1}>
      {usage === null ? (
        <Stack direction="row" spacing={1} alignItems="center">
          <CircularProgress
            size={14}
            aria-label="Counting what uses this column"
          />
          <Typography variant="body2">
            Counting what uses this column…
          </Typography>
        </Stack>
      ) : usage.entities === 0 ? (
        <Typography variant="body2">Nothing uses this column yet.</Typography>
      ) : (
        <Typography variant="body2">
          It&apos;s used by {plural(usage.entities, "entity", "entities")} with{" "}
          {plural(usage.records, "record", "records")}.
        </Typography>
      )}
      {unitChange && (
        <Typography variant="body2">
          Unit: {unitName(unitChange.from)} → {unitName(unitChange.to)}. Every
          value is relabelled where it shows, and none is converted:{" "}
          {example(unitChange.from)} becomes {example(unitChange.to)}.
        </Typography>
      )}
      {scaleChange && (
        <Typography variant="body2">
          Decimal places: {placesName(scaleChange.from)} →{" "}
          {placesName(scaleChange.to)}. Stored values are re-checked from their
          source and rounded to the new places, ties to the nearest even digit.
          Changes to these entities wait until that finishes.
        </Typography>
      )}
    </Stack>
  </Alert>
);
