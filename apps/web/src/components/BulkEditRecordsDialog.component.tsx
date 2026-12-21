import React, { useState } from "react";

import Alert from "@mui/material/Alert";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";

import type { ResolvedColumn } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";

import { DynamicRecordField } from "./DynamicRecordField.component";
import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { focusFirstInvalidField } from "../utils/form-validation.util";
import {
  initializeRecordFields,
  serializeRecordFields,
  validateRequiredFields,
} from "../utils/record-field-serialization.util";

export interface BulkEditRecordsDialogProps {
  open: boolean;
  columns: ResolvedColumn[];
  /** The zone a date and time is entered in (#1407). */
  zone: DisplayZone;
  /** Records the edit applies to. */
  count: number;
  isPending: boolean;
  serverError: ServerError | null;
  /** The fields to set, by normalized key, serialized as a record edit sends
   *  its `normalizedData`. */
  onSubmit: (data: Record<string, unknown>) => void;
  onClose: () => void;
}

const NONE_SET = "Choose at least one field to set";

/** "A", "A and B", "A, B and C". */
const listOf = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

const isEmptyValue = (value: unknown) =>
  value === "" || value == null || (Array.isArray(value) && value.length === 0);

/**
 * The warning every bulk edit shows (#1398 adversarial): it replaces the
 * ticked fields on every selected record with no undo, and a ticked field
 * left empty clears that field on all of them. A required one is left out:
 * the dialog refuses it instead.
 */
export function bulkEditWarning(
  chosen: ResolvedColumn[],
  values: Record<string, unknown>,
  count: number
): { replaces: string; clears: string | null } {
  const records =
    count === 1 ? "the record" : `all ${count.toLocaleString()} records`;
  const cleared = chosen
    .filter((c) => !c.required && isEmptyValue(values[c.normalizedKey]))
    .map((c) => c.label);
  return {
    replaces: `Updating replaces the ticked fields on ${records}. This can't be undone.`,
    clears:
      cleared.length === 0
        ? null
        : `${listOf(cleared)} ${cleared.length === 1 ? "is" : "are"} empty, so ${cleared.length === 1 ? "it" : "they"} will be cleared on ${records}.`,
  };
}

/**
 * #1304: set fields on many records at once. Every field is left unchanged
 * until its checkbox is ticked; the ticked ones validate and serialize as
 * the record edit dialog's do (`validateRequiredFields`, the recorded
 * exception to `validateWithSchema`: the schema is the entity's columns).
 */
export const BulkEditRecordsDialog: React.FC<BulkEditRecordsDialogProps> = ({
  open,
  columns,
  zone,
  count,
  isPending,
  serverError,
  onSubmit,
  onClose,
}) => {
  const [setKeys, setSetKeys] = useState<ReadonlySet<string>>(new Set());
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const firstRef = useDialogAutoFocus(open);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSetKeys(new Set());
      setValues(initializeRecordFields(columns));
      setErrors({});
      setTouched({});
    }
  }

  const chosen = columns.filter((c) => setKeys.has(c.normalizedKey));

  const toggle = (key: string, on: boolean) => {
    setSetKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      if (on) delete next._form;
      return next;
    });
  };

  const handleChange = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleSubmit = () => {
    if (isPending) return;
    if (chosen.length === 0) {
      setErrors({ _form: NONE_SET });
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    const allTouched: Record<string, boolean> = {};
    for (const col of chosen) allTouched[col.normalizedKey] = true;
    setTouched(allTouched);
    const requiredErrors = validateRequiredFields(chosen, values);
    const { data, errors: serializationErrors } = serializeRecordFields(
      chosen,
      values
    );
    const merged = { ...requiredErrors, ...serializationErrors };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    onSubmit(data);
  };

  const noneSetError = errors._form;
  const warning = bulkEditWarning(chosen, values, count);

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="Edit records"
      maxWidth="sm"
      fullWidth
      onSubmit={handleSubmit}
      actions={
        <Stack direction="row" spacing={1}>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(isPending, "Wait for this to finish")}
          >
            Cancel
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={handleSubmit}
            gate={pendingGate(isPending, "Starting…")}
          >
            {isPending ? "Starting…" : `Update ${count.toLocaleString()}`}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2" color="text.secondary">
          Choose the fields to set on {count.toLocaleString()}{" "}
          {count === 1 ? "record" : "records"}. Fields you leave unticked stay
          as they are.
        </Typography>
        {/* A standing notice, not an alert: a polite region announces the
            clear line as fields are ticked, and "alert" stays the server
            error's. */}
        <Alert severity="warning" role="status">
          {warning.replaces}
          {warning.clears && (
            <>
              <br />
              {warning.clears}
            </>
          )}
        </Alert>
        {columns.map((col, i) => {
          const isSet = setKeys.has(col.normalizedKey);
          return (
            <Stack key={col.normalizedKey} spacing={1}>
              <FormControlLabel
                label={`Set ${col.label}`}
                control={
                  <Checkbox
                    checked={isSet}
                    disabled={isPending}
                    inputRef={i === 0 ? firstRef : undefined}
                    onChange={(e) =>
                      toggle(col.normalizedKey, e.target.checked)
                    }
                    slotProps={{
                      input: {
                        "aria-invalid": i === 0 && !!noneSetError,
                        ...(i === 0 && noneSetError
                          ? { "aria-describedby": "bulk-edit-none-set" }
                          : {}),
                      },
                    }}
                  />
                }
              />
              {isSet && (
                <DynamicRecordField
                  zone={zone}
                  column={col}
                  value={values[col.normalizedKey]}
                  onChange={handleChange}
                  onBlur={() =>
                    setTouched((prev) => ({
                      ...prev,
                      [col.normalizedKey]: true,
                    }))
                  }
                  error={errors[col.normalizedKey]}
                  touched={touched[col.normalizedKey]}
                  disabled={isPending}
                />
              )}
            </Stack>
          );
        })}
        {noneSetError && (
          <FormHelperText error id="bulk-edit-none-set">
            {noneSetError}
          </FormHelperText>
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
