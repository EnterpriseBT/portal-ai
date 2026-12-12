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
  /** Labels a saved value that isn't serving: one no longer among the
   *  options (retired, or not offered by this install), or one the plan now
   *  excludes, which then reads as the card does, e.g. "Claude Haiku 4.5
   *  (your plan changed)" (#1180). */
  unavailableLabel?: string;
  /** Describes the picker, e.g. the read-only reason. */
  describedBy?: string;
  /** Lets the section move focus to the picker. */
  inputRef?: React.Ref<{ focus: () => void }>;
  /** Set while the role is on one of the org's own accounts (#1181): the
   *  models that account can run, which are then the only options. There's
   *  no "(default)" there: the default follows the platform's account. */
  accountModels?: AiModelOption[];
  /** The model picked, or null for the "(default)" one: following it. */
  onChange: (modelId: string | null) => void;
}

const withRetirement = (o: AiModelOption) =>
  o.retiresOn ? `${o.displayName} (retires ${o.retiresOn})` : o.displayName;

/** The "(default)" option's value: following the default (null), apart
 *  from any saved pick of the same model (#1180). */
const FOLLOW_DEFAULT = "__follow-default__";

/**
 * A role's model picker (#1178). The default comes first, marked
 * "(default)": picking it follows the default (null), so the role moves
 * with it. A role saved on the model that is now its default (a pick made
 * before, or a model that became the default since) shows that pick as its
 * own option, "(saved, won't follow the default)", so the difference is
 * visible and picking "(default)" is a real change (#1180). Then the other
 * offered models, then the ones the plan excludes, disabled.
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
  accountModels,
  onChange,
}) => {
  if (accountModels) {
    const known = accountModels.some((o) => o.modelId === value);
    const options = [
      ...accountModels.map((o) => ({
        value: o.modelId,
        label: withRetirement(o),
      })),
      ...(value !== null && !known
        ? [
            {
              value,
              label: unavailableLabel ?? `${value} (unavailable)`,
              disabled: true,
            },
          ]
        : []),
    ];
    return (
      <Select
        label={label}
        fullWidth
        value={value ?? ""}
        options={options}
        inputRef={inputRef}
        onChange={(e) => onChange(String(e.target.value))}
        slotProps={{
          input: { readOnly },
          select: {
            SelectDisplayProps: {
              ...(readOnly ? { "aria-readonly": true } : {}),
              ...(describedBy ? { "aria-describedby": describedBy } : {}),
            },
          },
        }}
      />
    );
  }
  const others = choices.filter((o) => o.modelId !== defaultOption.modelId);
  const pinnedToDefault = value === defaultOption.modelId;
  const known = [defaultOption, ...others, ...excluded];
  const missing =
    value !== null && !known.some((o) => o.modelId === value)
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
      value: FOLLOW_DEFAULT,
      label: `${withRetirement(defaultOption)} (default)`,
    },
    ...(pinnedToDefault
      ? [
          {
            value: defaultOption.modelId,
            label: `${withRetirement(defaultOption)} (saved, won't follow the default)`,
          },
        ]
      : []),
    ...others.map((o) => ({ value: o.modelId, label: withRetirement(o) })),
    ...excluded.map((o) => ({
      value: o.modelId,
      label:
        o.modelId === value && unavailableLabel
          ? unavailableLabel
          : `${o.displayName} (not on your plan)`,
      disabled: true,
    })),
    ...missing,
  ];
  return (
    <Select
      label={label}
      fullWidth
      value={value ?? FOLLOW_DEFAULT}
      options={options}
      inputRef={inputRef}
      onChange={(e) => {
        const picked = String(e.target.value);
        onChange(picked === FOLLOW_DEFAULT ? null : picked);
      }}
      slotProps={{
        input: { readOnly },
        // The combobox is what takes focus, so it carries the read-only
        // state and its reason (#1180); the theme hides the arrow.
        select: {
          SelectDisplayProps: {
            ...(readOnly ? { "aria-readonly": true } : {}),
            ...(describedBy ? { "aria-describedby": describedBy } : {}),
          },
        },
      }}
    />
  );
};
