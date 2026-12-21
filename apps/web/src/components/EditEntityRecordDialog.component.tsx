import React, { useMemo, useState } from "react";

import type {
  EntityRecordPatchRequestBody,
  ResolvedColumn,
} from "@portalai/core/contracts";
import type { EntityRecord } from "@portalai/core/models";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";

import { ClearStoredValueButton } from "./ClearStoredValueButton.component";
import { DynamicRecordField } from "./DynamicRecordField.component";
import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { focusFirstInvalidField } from "../utils/form-validation.util";
import {
  sameFieldValue,
  serializeRecordFields,
  validateRequiredFields,
  initializeRecordFields,
  unreadableFieldHint,
  unreadableFieldKeys,
} from "../utils/record-field-serialization.util";

export interface EditEntityRecordDialogProps {
  open: boolean;
  onClose: () => void;
  columns: ResolvedColumn[];
  /** The zone a date and time is entered in (#1407). */
  zone: DisplayZone;
  normalizedData: Record<string, unknown>;
  /** The record's validation errors; they mark a stored value its column can't read (#1410). */
  validationErrors?: EntityRecord["validationErrors"];
  onSubmit: (body: EntityRecordPatchRequestBody) => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}

const EditForm: React.FC<{
  columns: ResolvedColumn[];
  zone: DisplayZone;
  normalizedData: Record<string, unknown>;
  validationErrors?: EntityRecord["validationErrors"];
  onSubmit: (body: EntityRecordPatchRequestBody) => void;
  onClose: () => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}> = ({
  columns,
  zone,
  normalizedData,
  validationErrors,
  onSubmit,
  onClose,
  isPending = false,
  serverError,
}) => {
  // #1410: fields whose stored value the column can't read. They seed empty,
  // so their initial value is a stand-in, not the stored one.
  const unreadable = useMemo(
    () => unreadableFieldKeys(columns, normalizedData, validationErrors),
    [columns, normalizedData, validationErrors]
  );
  // #1408: the form's starting values, kept so Save can send only the fields
  // the user changed. A stored value the column can't read arrives here as
  // null; sending it back would erase the raw value it stands in for.
  const [initialValues] = useState<Record<string, unknown>>(() =>
    initializeRecordFields(columns, normalizedData)
  );
  const [values, setValues] = useState<Record<string, unknown>>(initialValues);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // #1410: unreadable fields the user edited, and those marked to clear.
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [cleared, setCleared] = useState<Record<string, boolean>>({});
  const firstRef = useDialogAutoFocus(true);

  const handleChange = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    // #1410: editing an unreadable field takes back a pending Clear; the
    // edited value is what Save sends, and emptying it again keeps the
    // stored value, as for any untouched field.
    if (unreadable.has(key)) {
      if (!dirty[key]) setDirty((prev) => ({ ...prev, [key]: true }));
      if (cleared[key]) setCleared((prev) => ({ ...prev, [key]: false }));
    }
    // Clear error on change
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  // Clear also drops anything typed (or a box clicked) since opening, so the
  // field shows what Save will send: nothing in place of the stored value.
  const toggleCleared = (key: string) => {
    if (cleared[key]) {
      setCleared((prev) => ({ ...prev, [key]: false }));
      return;
    }
    setCleared((prev) => ({ ...prev, [key]: true }));
    setDirty((prev) => ({ ...prev, [key]: false }));
    setValues((prev) => ({ ...prev, [key]: initialValues[key] }));
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleBlur = (key: string) => {
    setTouched((prev) => ({ ...prev, [key]: true }));
  };

  const handleSubmit = () => {
    // Mark all fields as touched
    const allTouched: Record<string, boolean> = {};
    for (const col of columns) allTouched[col.normalizedKey] = true;
    setTouched(allTouched);

    // Validate required fields
    const requiredErrors = validateRequiredFields(columns, values);

    // Serialize values
    const { data: serializedData, errors: serializationErrors } =
      serializeRecordFields(columns, values);

    const mergedErrors = { ...requiredErrors, ...serializationErrors };
    if (Object.keys(mergedErrors).length > 0) {
      setErrors(mergedErrors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }

    // #1408: the PATCH keeps any field it doesn't name, so send only the
    // fields whose value differs from what the form started with. Both sides
    // go through the serializer, so a value that only reformats ("25.0" → "25")
    // doesn't count as a change. A column the record doesn't hold yet shows
    // its default (or an unchecked box); that value isn't stored, so it is
    // sent whenever it isn't empty.
    const { data: baseline } = serializeRecordFields(columns, initialValues);
    const changed: Record<string, unknown> = {};
    for (const col of columns) {
      const key = col.normalizedKey;
      const value = serializedData[key];
      const empty = value === null || value === undefined;
      // #1410: an unreadable field's seed stands in for a value the form
      // never saw, so it goes out only when edited to a value, or as null
      // when marked to clear (which resets any edit).
      if (unreadable.has(key)) {
        if (cleared[key] && !col.required) changed[key] = null;
        else if (dirty[key] && !empty) changed[key] = value;
        continue;
      }
      const unstored = !(key in normalizedData);
      if (
        unstored
          ? value !== null && value !== undefined
          : !sameFieldValue(col.type, value, baseline[key])
      ) {
        changed[key] = value;
      }
    }

    if (Object.keys(changed).length === 0) {
      onClose();
      return;
    }

    onSubmit({ normalizedData: changed });
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open
      onClose={onClose}
      title="Edit Record"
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
            gate={pendingGate(isPending)}
          >
            {isPending ? "Saving..." : "Save"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2" color="text.secondary">
          Edit the normalized field values for this record.
        </Typography>
        {columns.map((col, i) => {
          const key = col.normalizedKey;
          const isUnreadable = unreadable.has(key);
          const willClear = !!cleared[key] && !col.required;
          const canClear = isUnreadable && !col.required;
          return (
            <DynamicRecordField
              zone={zone}
              key={key}
              column={col}
              value={values[key]}
              onChange={handleChange}
              onBlur={() => handleBlur(key)}
              error={errors[key]}
              touched={touched[key]}
              inputRef={i === 0 ? firstRef : undefined}
              disabled={isPending}
              hint={
                isUnreadable ? unreadableFieldHint(col, willClear) : undefined
              }
              hintAction={
                canClear ? (
                  <ClearStoredValueButton
                    fieldLabel={col.label}
                    cleared={!!cleared[key]}
                    onToggle={() => toggleCleared(key)}
                    pending={isPending}
                  />
                ) : undefined
              }
            />
          );
        })}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export const EditEntityRecordDialog: React.FC<EditEntityRecordDialogProps> = ({
  open,
  onClose,
  columns,
  zone,
  normalizedData,
  validationErrors,
  onSubmit,
  isPending = false,
  serverError,
}) => {
  if (!open) return null;

  return (
    <EditForm
      key={JSON.stringify(normalizedData)}
      columns={columns}
      zone={zone}
      normalizedData={normalizedData}
      validationErrors={validationErrors}
      onSubmit={onSubmit}
      onClose={onClose}
      isPending={isPending}
      serverError={serverError}
    />
  );
};
