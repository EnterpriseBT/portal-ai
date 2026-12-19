import React from "react";
import TextField, { type TextFieldProps } from "@mui/material/TextField";
import MuiMenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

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
    // A disabled option that says why stays reachable by keyboard, so its
    // reason is read, and the chosen value shows its label alone.
    const hasReasons = options.some((o) => o.disabled && o.disabledReason);
    const merged =
      hasIcons || hasReasons
        ? {
            ...slotProps,
            select: {
              renderValue: (value: unknown) => {
                const option = options.find((o) => o.value === value);
                if (!option) return placeholder ?? "";
                return hasIcons ? withIcon(option) : option.label;
              },
              ...(hasReasons
                ? {
                    MenuProps: {
                      slotProps: { list: { disabledItemsFocusable: true } },
                    },
                  }
                : {}),
              ...(selectSlot && typeof selectSlot === "object"
                ? selectSlot
                : {}),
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
            {option.disabled && option.disabledReason ? (
              <Stack component="span">
                {option.icon ? withIcon(option) : <span>{option.label}</span>}
                <Typography
                  component="span"
                  variant="caption"
                  color="text.secondary"
                >
                  {option.disabledReason}
                </Typography>
              </Stack>
            ) : option.icon ? (
              withIcon(option)
            ) : (
              option.label
            )}
          </MuiMenuItem>
        ))}
      </TextField>
    );
  }
);

export default Select;
