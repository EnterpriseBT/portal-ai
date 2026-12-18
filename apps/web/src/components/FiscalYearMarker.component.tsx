import React from "react";

import { Select, Stack, Typography, type ActionGate } from "@portalai/core/ui";

export interface FiscalYearMarkerUIProps {
  /** The key of the set marked as the fiscal year, or `calendar_year`. */
  value: string;
  /** The sets that can be the fiscal year: whole-year patterns, plus the
   *  calendar year first. */
  options: { key: string; name: string }[];
  /** `org.write` decides it: without it the marker is read-only. */
  gate: ActionGate;
  /** True while a change is saved. */
  pending: boolean;
  onChange: (key: string) => void;
}

/**
 * Chooses which set is the organization's fiscal year (#1350). Only a
 * whole-year pattern can be it; sets that follow the fiscal year move when
 * it changes.
 */
export const FiscalYearMarkerUI: React.FC<FiscalYearMarkerUIProps> = ({
  value,
  options,
  gate,
  pending,
  onChange,
}) => {
  const current = options.find((o) => o.key === value)?.name ?? value;
  if (gate.kind !== "allow") {
    return (
      <Stack spacing={0.5}>
        <Typography variant="body2" color="text.secondary">
          Fiscal year
        </Typography>
        <Typography variant="body1">{current}</Typography>
      </Stack>
    );
  }
  return (
    <Select
      label="Fiscal year"
      fullWidth
      value={value}
      disabled={pending}
      options={options.map((o) => ({ value: o.key, label: o.name }))}
      onChange={(e) => onChange(String(e.target.value))}
      helperText={
        pending
          ? "Saving…"
          : "Sets that follow the fiscal year move with it. Only a set of whole years can be the fiscal year."
      }
    />
  );
};
