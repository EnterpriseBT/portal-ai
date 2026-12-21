import React, { useState } from "react";

import type { OrgUnit } from "@portalai/core/models";
import { MAX_SCALE } from "@portalai/core/utils";
import {
  Select,
  Stack,
  Typography,
  type ActionGate,
  type SelectOption,
} from "@portalai/core/ui";

import { UnitDialog } from "./UnitDialog.component";
import { UnitPickerUI, type UnitChoice } from "./UnitPicker.component";
import { sdk } from "../api/sdk";
import { decideActionGate } from "../utils/action-gate.util";
import { useCapabilities } from "../utils/use-capabilities.util";

export interface NumberColumnSettingsUIProps {
  /** Decimal places stored and shown; null keeps values exactly as given. */
  scale: number | null;
  unit: UnitChoice;
  orgUnits: OrgUnit[];
  onScaleChange: (scale: number | null) => void;
  onUnitChange: (unit: UnitChoice) => void;
  /** True when editing a column whose saved scale differs from `scale`. */
  scaleChanged: boolean;
  addUnitGate: ActionGate;
  onAddUnit: () => void;
  disabled?: boolean;
}

const EXACT = "exact";

const SCALE_OPTIONS: SelectOption[] = [
  { value: EXACT, label: "Exact, as given" },
  ...Array.from({ length: MAX_SCALE + 1 }, (_, places) => ({
    value: String(places),
    label:
      places === 0
        ? "0 — whole numbers"
        : `${places} — 0.${"0".repeat(places - 1)}1`,
  })),
];

/**
 * A number column's decimal places and unit (#1349). Values are stored
 * exactly, rounded half-even to the places set here; the unit labels them.
 */
export const NumberColumnSettingsUI: React.FC<NumberColumnSettingsUIProps> = ({
  scale,
  unit,
  orgUnits,
  onScaleChange,
  onUnitChange,
  scaleChanged,
  addUnitGate,
  onAddUnit,
  disabled,
}) => (
  <Stack spacing={2}>
    <Select
      label="Decimal places"
      value={scale === null ? EXACT : String(scale)}
      onChange={(e) =>
        onScaleChange(e.target.value === EXACT ? null : Number(e.target.value))
      }
      options={SCALE_OPTIONS}
      disabled={disabled}
      helperText="Values are rounded to this many places when they're saved, ties to the nearest even digit."
      fullWidth
    />
    {scaleChanged && (
      <Typography variant="body2" color="text.secondary">
        Stored values will be re-checked at the new number of places. Changes to
        the entities that use this column wait until that finishes.
      </Typography>
    )}
    <UnitPickerUI
      value={unit}
      orgUnits={orgUnits}
      onChange={onUnitChange}
      addGate={addUnitGate}
      onAddUnit={onAddUnit}
      disabled={disabled}
    />
  </Stack>
);

export type NumberColumnSettingsProps = Omit<
  NumberColumnSettingsUIProps,
  "orgUnits" | "addUnitGate" | "onAddUnit"
>;

/** How a column definition dialog renders a number column's settings: the
 *  page passes the wired `NumberColumnSettings`, keeping the dialog pure. */
export type RenderNumberSettings = (
  props: NumberColumnSettingsProps
) => React.ReactNode;

/**
 * A number column's settings, wired (#1349): the organization's units, and
 * an add-unit dialog whose new unit is picked once it saves. Adding a unit
 * needs `org.write` or permission to create columns, as the route checks.
 */
export const NumberColumnSettings: React.FC<NumberColumnSettingsProps> = (
  props
) => {
  const { can, canOnResource } = useCapabilities();
  const units = sdk.units.list({ limit: 200 });
  const [adding, setAdding] = useState(false);
  const addUnitGate = decideActionGate({
    allowed: can("org.write") || canOnResource("column_definition", "create"),
  });

  return (
    <>
      <NumberColumnSettingsUI
        {...props}
        orgUnits={units.data?.units ?? []}
        addUnitGate={addUnitGate}
        onAddUnit={() => setAdding(true)}
      />
      <UnitDialog
        open={adding}
        editing={null}
        onClose={() => setAdding(false)}
        onSaved={(unit) =>
          props.onUnitChange({
            ...props.unit,
            builtin: null,
            orgUnitId: unit.id,
          })
        }
      />
    </>
  );
};
