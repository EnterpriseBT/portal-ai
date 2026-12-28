import React from "react";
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

export interface InfiniteScrollSelectProps extends SelectBaseProps {
  value: string | null;
  onChange: (value: string | null) => void;
  fetchPage: (params: FetchPageParams) => Promise<FetchPageResult>;
  pageSize?: number;
  debounceMs?: number;
}

export const InfiniteScrollSelect: React.FC<InfiniteScrollSelectProps> = ({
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

  const selectedOption = options.find((o) => o.value === value) ?? null;

  return (
    <ScrollTopRef.Provider value={scrollTopRef}>
      <SentinelRefContext.Provider value={setSentinelRef}>
        <InfiniteLoadingContext.Provider value={loading}>
          <MuiAutocomplete<SelectOption>
            options={options}
            value={selectedOption}
            inputValue={inputValue}
            open={open}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            onInputChange={(_event, newInputValue, reason) => {
              if (reason !== "reset") setInputValue(newInputValue);
            }}
            onChange={(_event, option) =>
              onChange(option ? String(option.value) : null)
            }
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
