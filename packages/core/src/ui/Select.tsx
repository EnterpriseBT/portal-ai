import React from "react";
import TextField, { type TextFieldProps } from "@mui/material/TextField";
import MuiMenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";

import type { SelectOption } from "./searchable-select/types.js";

export type { SelectOption };

export type SelectProps = Omit<TextFieldProps, "select"> & {
  options: SelectOption[];
  placeholder?: string;
  [key: `data-${string}`]: string;
};

/** An option's icon before its label. The icon is decorative: the label
 *  names the option, so an icon passes `aria-hidden`. */
const withIcon = (option: SelectOption) => (
  <Stack component="span" direction="row" spacing={1} alignItems="center">
    {option.icon}
    <span>{option.label}</span>
  </Stack>
);

export const Select = React.forwardRef<HTMLDivElement, SelectProps>(
  (
    {
      options,
      placeholder,
      variant = "outlined",
      size = "small",
      slotProps,
      ...props
    },
    ref
  ) => {
    // With icons, the chosen value shows its icon too.
    const hasIcons = options.some((o) => o.icon);
    const selectSlot =
      slotProps && typeof slotProps === "object" ? slotProps.select : undefined;
    const merged = hasIcons
      ? {
          ...slotProps,
          select: {
            renderValue: (value: unknown) => {
              const option = options.find((o) => o.value === value);
              return option ? withIcon(option) : (placeholder ?? "");
            },
            ...(selectSlot && typeof selectSlot === "object" ? selectSlot : {}),
          },
        }
      : slotProps;
    return (
      <TextField
        ref={ref}
        select
        variant={variant}
        size={size}
        slotProps={merged}
        {...props}
      >
        {placeholder && (
          <MuiMenuItem value="" disabled>
            {placeholder}
          </MuiMenuItem>
        )}
        {options.map((option) => (
          <MuiMenuItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
          >
            {option.icon ? withIcon(option) : option.label}
          </MuiMenuItem>
        ))}
      </TextField>
    );
  }
);

export default Select;
