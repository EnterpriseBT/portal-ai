import React, { useState, useCallback, useId } from "react";

import {
  TextField,
  Checkbox,
  FormControlLabel,
  FormHelperText,
  InputAdornment,
  MenuItem,
  Stack,
} from "@mui/material";
import { DateField, DateTimeField } from "@portalai/core/ui";
import type { ResolvedColumn } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

import { CodeFieldUI } from "./CodeField.component";
import { geoJsonGeometryError } from "../utils/record-field-serialization.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";

// ── Props ────────────────────────────────────────────────────────────

export interface DynamicRecordFieldProps {
  column: ResolvedColumn;
  value: unknown;
  /** The zone a date and time is entered in (#1407). */
  zone: DisplayZone;
  onChange: (key: string, value: unknown) => void;
  /** Field-level error message (from validation). */
  error?: string;
  /** Whether this field has been touched (for showing errors). */
  touched?: boolean;
  /** Ref for auto-focus (passed to first field in dialog). */
  inputRef?: React.Ref<HTMLInputElement>;
  /** Called when the field loses focus. */
  onBlur?: () => void;
  /** Disable the field (e.g., during submission). */
  disabled?: boolean;
  /**
   * Helper text shown while no error shows, read as the field's description
   * (#1410: the stored value couldn't be read).
   */
  hint?: string;
  /** A control shown at the end of the hint's row, wrapping under it when narrow. */
  hintAction?: React.ReactNode;
}

const CODE_EDITOR_PLACEHOLDER: Partial<Record<string, string>> = {
  json: "{}",
  array: "[]",
};

const GEOMETRY_HELPER_TEXT =
  'GeoJSON geometry, e.g. {"type":"Point","coordinates":[lng,lat]}';

// ── Component ────────────────────────────────────────────────────────

export const DynamicRecordField: React.FC<DynamicRecordFieldProps> = ({
  column,
  value,
  zone,
  onChange,
  error,
  touched,
  onBlur,
  inputRef,
  disabled,
  hint,
  hintAction,
}) => {
  const hintId = useId();
  const [localError, setLocalError] = useState<string | undefined>();

  const showError = touched && !!(error || localError);
  const errorText = touched ? error || localError : undefined;
  // The hint's action stays beside whatever text the helper row shows, an
  // error included, wrapping under it when the row is narrow.
  const helperMessage = errorText || hint;
  const helperText =
    helperMessage && hintAction ? (
      <Stack
        component="span"
        direction="row"
        flexWrap="wrap"
        alignItems="center"
        justifyContent="space-between"
        columnGap={1}
      >
        <span>{helperMessage}</span>
        {hintAction}
      </Stack>
    ) : (
      helperMessage
    );

  const handleBlurCodeEditor = useCallback(
    (raw: string) => {
      onBlur?.();
      if (raw === "") {
        setLocalError(undefined);
        return;
      }
      const isGeometry = column.type === "geometry";
      try {
        const parsed = JSON.parse(raw);
        if (column.type === "array" && !Array.isArray(parsed)) {
          setLocalError("Value must be a JSON array");
          return;
        }
        const geometryProblem = isGeometry
          ? geoJsonGeometryError(parsed)
          : null;
        if (geometryProblem) {
          setLocalError(geometryProblem);
          return;
        }
        // #757: validate only. Reformatting the text here grew the field
        // between a press and release on the dialog's submit button, so the
        // click that blurred the field was lost.
        setLocalError(undefined);
      } catch (e) {
        setLocalError(
          `${isGeometry ? "Invalid GeoJSON" : "Invalid JSON"}: ${(e as Error).message}`
        );
      }
    },
    [column.type, onBlur]
  );

  switch (column.type) {
    case "boolean": {
      const checkbox = (
        <FormControlLabel
          control={
            <Checkbox
              checked={Boolean(value)}
              onChange={(e) => onChange(column.normalizedKey, e.target.checked)}
              disabled={disabled}
              slotProps={{
                input: {
                  ref: inputRef,
                  "aria-describedby": hint ? hintId : undefined,
                },
              }}
            />
          }
          label={column.label}
        />
      );
      if (!hint) return checkbox;
      return (
        <Stack>
          {checkbox}
          <FormHelperText component="div">
            <Stack
              direction="row"
              flexWrap="wrap"
              alignItems="center"
              justifyContent="space-between"
              columnGap={1}
            >
              <span id={hintId}>{hint}</span>
              {hintAction}
            </Stack>
          </FormHelperText>
        </Stack>
      );
    }

    case "number":
      return (
        // #1349: a text field, not type="number", which reads its value
        // through a float. The unit is shown after the value.
        <TextField
          label={column.label}
          value={value ?? ""}
          onChange={(e) => onChange(column.normalizedKey, e.target.value)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
          slotProps={{
            input: column.unit
              ? {
                  endAdornment: (
                    <InputAdornment position="end">
                      {column.unit.label}
                    </InputAdornment>
                  ),
                }
              : undefined,
            htmlInput: {
              inputMode: "decimal",
              "aria-invalid": showError,
            },
          }}
        />
      );

    case "date":
      return (
        <DateField
          label={column.label}
          value={String(value ?? "")}
          onChange={(next) => onChange(column.normalizedKey, next)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
        />
      );

    case "datetime":
      return (
        <DateTimeField
          label={column.label}
          timeZone={zone}
          value={String(value ?? "")}
          onChange={(next) => onChange(column.normalizedKey, next)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
        />
      );

    case "enum": {
      const hasOptions =
        column.enumValues != null && column.enumValues.length > 0;

      if (!hasOptions) {
        return (
          <TextField
            label={column.label}
            value={value ?? ""}
            onChange={(e) => onChange(column.normalizedKey, e.target.value)}
            onBlur={blurUnlessDialogControl(() => onBlur?.())}
            fullWidth
            size="small"
            disabled={disabled}
            inputRef={inputRef}
            required={column.required}
            error={showError}
            helperText={helperText}
            slotProps={{
              htmlInput: { "aria-invalid": showError },
            }}
          />
        );
      }

      return (
        <TextField
          label={column.label}
          select
          value={value ?? ""}
          onChange={(e) => onChange(column.normalizedKey, e.target.value)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
          slotProps={{
            htmlInput: { "aria-invalid": showError },
          }}
        >
          {!column.required && (
            <MenuItem value="">
              <em>None</em>
            </MenuItem>
          )}
          {column.enumValues!.map((opt) => (
            <MenuItem key={opt} value={opt}>
              {opt}
            </MenuItem>
          ))}
        </TextField>
      );
    }

    case "json":
    case "array":
    case "geometry":
      // #1220: highlighted JSON with Format. #757 still holds: Format is
      // explicit, never on blur, which only validates.
      return (
        <CodeFieldUI
          copyable
          label={column.label}
          language="json"
          size="small"
          minRows={4}
          value={typeof value === "string" ? value : String(value ?? "")}
          onChange={(next) => onChange(column.normalizedKey, next)}
          onBlur={(e) => handleBlurCodeEditor(e.target.value)}
          placeholder={CODE_EDITOR_PLACEHOLDER[column.type]}
          disabled={disabled}
          // The dialog's autofocus ref is typed for an input; the element
          // here is a textarea, which focus() treats the same.
          inputRef={
            inputRef as React.Ref<HTMLTextAreaElement | HTMLInputElement>
          }
          required={column.required}
          error={showError}
          helperText={
            helperText ||
            (column.type === "geometry" ? GEOMETRY_HELPER_TEXT : undefined)
          }
        />
      );

    case "reference-array":
      return (
        <TextField
          label={column.label}
          value={value ?? ""}
          onChange={(e) => onChange(column.normalizedKey, e.target.value)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          multiline
          rows={2}
          placeholder="Comma-separated IDs"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
          slotProps={{
            htmlInput: { "aria-invalid": showError },
          }}
        />
      );

    // string, reference, and any unknown types
    default:
      return (
        <TextField
          label={column.label}
          value={value ?? ""}
          onChange={(e) => onChange(column.normalizedKey, e.target.value)}
          onBlur={blurUnlessDialogControl(() => onBlur?.())}
          fullWidth
          size="small"
          disabled={disabled}
          inputRef={inputRef}
          required={column.required}
          error={showError}
          helperText={helperText}
          slotProps={{
            htmlInput: { "aria-invalid": showError },
          }}
        />
      );
  }
};
