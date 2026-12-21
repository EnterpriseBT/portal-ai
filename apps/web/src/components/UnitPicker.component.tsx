import React from "react";

import type { OrgUnit } from "@portalai/core/models";
import { BUILTIN_UNITS, CURRENCIES } from "@portalai/core/registries";
import {
  GatedButton,
  Icon,
  IconName,
  SearchableSelect,
  Stack,
  Typography,
  type ActionGate,
  type SelectOption,
} from "@portalai/core/ui";

/** A number column's unit (#1349): a currency, a named unit (built-in or the
 *  organization's), both for a rate, or neither. */
export interface UnitChoice {
  currency: string | null;
  builtin: string | null;
  orgUnitId: string | null;
}

export const NO_UNIT: UnitChoice = {
  currency: null,
  builtin: null,
  orgUnitId: null,
};

export interface UnitPickerUIProps {
  value: UnitChoice;
  /** The organization's own units. */
  orgUnits: OrgUnit[];
  onChange: (value: UnitChoice) => void;
  /** Adding a unit needs `org.write` or permission to create columns. */
  addGate: ActionGate;
  /** Opens the add-unit dialog; the new unit is selected once it saves. */
  onAddUnit: () => void;
  disabled?: boolean;
}

const CURRENCY_OPTIONS: SelectOption[] = CURRENCIES.map((c) => ({
  value: c.code,
  label: `${c.code} — ${c.name}`,
}));

const builtinValue = (key: string) => `builtin:${key}`;
const orgValue = (id: string) => `org:${id}`;

function namedValue(value: UnitChoice): string | null {
  if (value.builtin) return builtinValue(value.builtin);
  if (value.orgUnitId) return orgValue(value.orgUnitId);
  return null;
}

/**
 * Picks a number column's unit (#1349). Setting a currency and a unit makes a
 * rate, such as US dollars per square foot. The unit labels the column's
 * values wherever they're shown; nothing converts them.
 */
export const UnitPickerUI: React.FC<UnitPickerUIProps> = ({
  value,
  orgUnits,
  onChange,
  addGate,
  onAddUnit,
  disabled,
}) => {
  const namedOptions: SelectOption[] = [
    ...BUILTIN_UNITS.map((u) => ({
      value: builtinValue(u.key),
      label: `${u.label} (${u.suffix})`,
      description: "Built-in",
    })),
    ...orgUnits.map((u) => ({
      value: orgValue(u.id),
      label: `${u.label} (${u.suffix})`,
      description: "Your organization's",
    })),
  ];

  const handleNamed = (selected: string | null) => {
    const builtin = selected?.startsWith("builtin:")
      ? selected.slice("builtin:".length)
      : null;
    const orgUnitId = selected?.startsWith("org:")
      ? selected.slice("org:".length)
      : null;
    onChange({ ...value, builtin, orgUnitId });
  };

  return (
    <Stack spacing={1.5}>
      <SearchableSelect
        label="Currency"
        placeholder="None"
        options={CURRENCY_OPTIONS}
        value={value.currency}
        onChange={(currency) => onChange({ ...value, currency })}
        disabled={disabled}
        fullWidth
      />
      <Stack direction="row" spacing={1} alignItems="center">
        <SearchableSelect
          label="Unit"
          placeholder="None"
          options={namedOptions}
          value={namedValue(value)}
          onChange={handleNamed}
          disabled={disabled}
          fullWidth
        />
        <GatedButton
          type="button"
          variant="outlined"
          gate={addGate}
          onClick={onAddUnit}
          startIcon={<Icon name={IconName.Add} />}
          aria-label="Add unit"
        >
          Add
        </GatedButton>
      </Stack>
      <Typography variant="body2" color="text.secondary">
        Set both for a rate, such as US dollars per square foot. A unit labels
        the values; it doesn&rsquo;t convert them.
      </Typography>
    </Stack>
  );
};
