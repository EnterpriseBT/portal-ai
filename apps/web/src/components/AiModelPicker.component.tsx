import React from "react";

import { Select } from "@portalai/core/ui";

import type { AiModelOption } from "../utils/ai-models-view.util";

export interface AiModelPickerUIProps {
  /** The role's user-facing name, which labels the picker. */
  label: string;
  /** The model id chosen, or null when the role follows its default,
   *  which shows the default model. */
  value: string | null;
  defaultOption: AiModelOption;
  /** What the plan offers, the default among them. */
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
  /** Lets the section move focus to the picker. */
  inputRef?: React.Ref<{ focus: () => void }>;
  /** The model picked, or null for the "(default)" one: following it. */
  onChange: (modelId: string | null) => void;
}

const withRetirement = (o: AiModelOption) =>
  o.retiresOn ? `${o.displayName} (retires ${o.retiresOn})` : o.displayName;

/**
 * A role's model picker (#1178). Every model the plan offers is listed
 * once, the current default marked "(default)", then the models the plan
 * excludes, disabled. Picking another model saves it; picking the
 * "(default)" one follows the default (null), so the role moves with it
 * (#1180: this replaced the row's separate "Use default").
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
  inputRef,
  onChange,
}) => {
  const offered = [
    defaultOption,
    ...choices.filter((o) => o.modelId !== defaultOption.modelId),
  ];
  const shown = value ?? defaultOption.modelId;
  const missing = ![...offered, ...excluded].some((o) => o.modelId === shown)
    ? [
        {
          value: shown,
          label: unavailableLabel ?? `${shown} (unavailable)`,
          disabled: true,
        },
      ]
    : [];
  const options = [
    ...offered.map((o) => ({
      value: o.modelId,
      label:
        o.modelId === defaultOption.modelId
          ? `${withRetirement(o)} (default)`
          : withRetirement(o),
    })),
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
      value={shown}
      options={options}
      inputRef={inputRef}
      onChange={(e) => {
        const picked = String(e.target.value);
        onChange(picked === defaultOption.modelId ? null : picked);
      }}
      slotProps={{
        input: { readOnly },
        htmlInput: describedBy ? { "aria-describedby": describedBy } : {},
      }}
    />
  );
};
