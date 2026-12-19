import React from "react";

import { Select, Stack, Typography, type ActionGate } from "@portalai/core/ui";

import { ConfirmFiscalYearDialogUI } from "./ConfirmFiscalYearDialog.component";
import type { ServerError } from "../utils/api.util";
import type { FiscalYearChoice } from "../utils/period-set-display.util";

export interface FiscalYearMarkerUIProps {
  /** The key of the set marked as the fiscal year, or `calendar_year`. */
  value: string;
  /** What the fiscal year can be: the calendar year first, then each
   *  whole-year set; one that would strand the sets following the fiscal
   *  year is disabled with its reason. */
  options: FiscalYearChoice[];
  /** How many sets follow the fiscal year. */
  followerCount: number;
  /** `org.write` decides it: without it the marker is read-only. */
  gate: ActionGate;
  /** The set chosen and awaiting confirmation, or null. */
  proposedKey: string | null;
  /** True while a change is saved. */
  pending: boolean;
  serverError?: ServerError | null;
  /** Ask to make a set the fiscal year; null cancels the ask. */
  onPropose: (key: string | null) => void;
  onConfirm: (key: string) => void;
}

/**
 * Chooses which set is the organization's fiscal year (#1350). Only a
 * whole-year pattern can be it, and a change is confirmed first, since sets
 * that follow the fiscal year move with it.
 */
export const FiscalYearMarkerUI: React.FC<FiscalYearMarkerUIProps> = ({
  value,
  options,
  followerCount,
  gate,
  proposedKey,
  pending,
  serverError,
  onPropose,
  onConfirm,
}) => {
  const nameOf = (key: string) =>
    options.find((o) => o.key === key)?.name ?? key;
  if (gate.kind !== "allow") {
    return (
      <Stack spacing={0.5}>
        <Typography variant="body2" color="text.secondary">
          Fiscal year
        </Typography>
        <Typography variant="body1">{nameOf(value)}</Typography>
      </Stack>
    );
  }
  return (
    <>
      <Select
        label="Fiscal year"
        fullWidth
        value={value}
        options={options.map((o) => ({
          value: o.key,
          label: o.name,
          disabled: !!o.disabledReason,
          disabledReason: o.disabledReason,
        }))}
        onChange={(e) => {
          const key = String(e.target.value);
          if (key !== value) onPropose(key);
        }}
        // Read-only, not disabled, while it saves: focus stays put.
        slotProps={{ select: { readOnly: pending } }}
        helperText={
          pending ? "Saving…" : "Sets that follow it move when it changes."
        }
      />
      <ConfirmFiscalYearDialogUI
        open={proposedKey !== null}
        setName={proposedKey ? nameOf(proposedKey) : ""}
        followerCount={followerCount}
        isPending={pending}
        serverError={serverError}
        onConfirm={() => proposedKey && onConfirm(proposedKey)}
        onClose={() => onPropose(null)}
      />
    </>
  );
};
