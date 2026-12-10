import React from "react";

import { Select } from "@portalai/core/ui";

import type { AiModelOption } from "../utils/ai-models-view.util";

/** The option value standing for "follow the role's default" (saves null). */
export const DEFAULT_OPTION_VALUE = "__default__";

export interface AiModelPickerUIProps {
  /** The role's user-facing name, which labels the picker. */
  label: string;
  /** The model id chosen, or null for the default. */
  value: string | null;
  defaultOption: AiModelOption;
  /** What the plan offers, the default first. */
  choices: AiModelOption[];
  /** Models the plan excludes, shown disabled. */
  excluded: AiModelOption[];
  /** True when the caller can't change models: the picker shows its value
   *  but can't be opened. */
  readOnly: boolean;
  /** Labels a saved value no longer among the options (retired, or not
   *  offered by this install), so the picker still shows it. */
  unavailableLabel?: string;
  /** Describes the picker, e.g. the read-only reason. */
  describedBy?: string;
  onChange: (modelId: string | null) => void;
}

const withRetirement = (o: AiModelOption) =>
  o.retiresOn ? `${o.displayName} (retires ${o.retiresOn})` : o.displayName;

/**
 * A role's model picker (#1178): "Default (<model>)" once and first, the
 * plan's other choices, then the models the plan excludes, disabled. The
 * default model isn't listed again as a choice: picking the default and
 * following it are the same, and save nothing (#1179).
 */
export const AiModelPickerUI: React.FC<AiModelPickerUIProps> = ({
  label,
  value,
  defaultOption,
  choices,
  excluded,
  readOnly,
  unavailableLabel,
  describedBy,
  onChange,
}) => {
  const listed = [defaultOption, ...choices, ...excluded];
  const missing =
    value !== null && !listed.some((o) => o.modelId === value)
      ? [
          {
            value,
            label: unavailableLabel ?? `${value} (unavailable)`,
            disabled: true,
          },
        ]
      : [];
  const options = [
    {
      value: DEFAULT_OPTION_VALUE,
      label: `Default (${withRetirement(defaultOption)})`,
    },
    ...choices
      .filter((o) => o.modelId !== defaultOption.modelId)
      .map((o) => ({ value: o.modelId, label: withRetirement(o) })),
    ...excluded.map((o) => ({
      value: o.modelId,
      label: `${o.displayName} (not on your plan)`,
      disabled: true,
    })),
    ...missing,
  ];
  return (
    <Select
      label={label}
      fullWidth
      value={value ?? DEFAULT_OPTION_VALUE}
      options={options}
      onChange={(e) => {
        const next = String(e.target.value);
        onChange(next === DEFAULT_OPTION_VALUE ? null : next);
      }}
      slotProps={{
        input: { readOnly },
        htmlInput: describedBy ? { "aria-describedby": describedBy } : {},
      }}
    />
  );
};
