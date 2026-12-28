import React, { useState, useEffect } from "react";
import MuiAutocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";

import type {
  SelectOption,
  SelectBaseProps,
  FetchPageParams,
  FetchPageResult,
} from "./types.js";
import { selectOptionKey } from "./option-key.js";
import { useInfiniteOptions } from "./useInfiniteOptions.js";
import {
  InfiniteListboxComponent,
  SentinelRefContext,
  InfiniteLoadingContext,
  ScrollTopRef,
} from "./InfiniteListbox.js";

export interface MultiInfiniteScrollSelectProps extends SelectBaseProps {
  value: string[];
  onChange: (values: string[]) => void;
  fetchPage: (params: FetchPageParams) => Promise<FetchPageResult>;
  pageSize?: number;
  debounceMs?: number;
}

export const MultiInfiniteScrollSelect: React.FC<
  MultiInfiniteScrollSelectProps
> = ({
  fetchPage,
  pageSize = 20,
  debounceMs = 300,
  value,
  onChange,
  label,
  placeholder,
  helperText,
  error,
  disabled,
  required,
  size = "small",
  fullWidth,
  inputRef,
}) => {
  const [selectedOptions, setSelectedOptions] = useState<SelectOption[]>([]);
  const {
    options,
    loading,
    open,
    setOpen,
    inputValue,
    setInputValue,
    scrollTopRef,
    setSentinelRef,
  } = useInfiniteOptions({ fetchPage, pageSize, debounceMs });

  // Keep selected options in sync with external value prop
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deriving this in render would bring back a removed value's chip when it's re-added
    setSelectedOptions((prev) => {
      if (value.length === 0) return [];
      return prev.filter((o) => value.includes(String(o.value)));
    });
  }, [value]);

  // Merge fetched options with selected options so chips always resolve
  const mergedOptions = [
    ...selectedOptions,
    ...options.filter((o) => !value.includes(String(o.value))),
  ];

  return (
    <ScrollTopRef.Provider value={scrollTopRef}>
      <SentinelRefContext.Provider value={setSentinelRef}>
        <InfiniteLoadingContext.Provider value={loading}>
          <MuiAutocomplete<SelectOption, true>
            multiple
            options={mergedOptions}
            value={selectedOptions}
            inputValue={inputValue}
            open={open}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            onInputChange={(_event, newInputValue, reason) => {
              if (reason !== "reset") setInputValue(newInputValue);
            }}
            onChange={(_event, selected) => {
              setSelectedOptions(selected);
              onChange(selected.map((o) => String(o.value)));
            }}
            isOptionEqualToValue={(option, val) => option.value === val.value}
            getOptionLabel={(option) => option.label}
            getOptionKey={selectOptionKey}
            filterOptions={(x) => x}
            disabled={disabled}
            size={size}
            fullWidth={fullWidth}
            ListboxComponent={InfiniteListboxComponent}
            renderInput={(params) => (
              <TextField
                {...params}
                inputRef={inputRef}
                label={label}
                placeholder={placeholder}
                helperText={helperText}
                error={error}
                required={required}
              />
            )}
          />
        </InfiniteLoadingContext.Provider>
      </SentinelRefContext.Provider>
    </ScrollTopRef.Provider>
  );
};
