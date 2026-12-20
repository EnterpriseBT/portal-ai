import React, { useState } from "react";

import type {
  EntityRecordPatchRequestBody,
  ResolvedColumn,
} from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { DynamicRecordField } from "./DynamicRecordField.component";
import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { focusFirstInvalidField } from "../utils/form-validation.util";
import {
  serializeRecordFields,
  validateRequiredFields,
  initializeRecordFields,
} from "../utils/record-field-serialization.util";

export interface EditEntityRecordDialogProps {
  open: boolean;
  onClose: () => void;
  columns: ResolvedColumn[];
  normalizedData: Record<string, unknown>;
  onSubmit: (body: EntityRecordPatchRequestBody) => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}

const EditForm: React.FC<{
  columns: ResolvedColumn[];
  normalizedData: Record<string, unknown>;
  onSubmit: (body: EntityRecordPatchRequestBody) => void;
  onClose: () => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}> = ({
  columns,
  normalizedData,
  onSubmit,
  onClose,
  isPending = false,
  serverError,
}) => {
  // #1408: the form's starting values, kept so Save can send only the fields
  // the user changed. A stored value the column can't read arrives here as
  // null; sending it back would erase the raw value it stands in for.
  const [initialValues] = useState<Record<string, unknown>>(() =>
    initializeRecordFields(columns, normalizedData)
  );
  const [values, setValues] = useState<Record<string, unknown>>(initialValues);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const firstRef = useDialogAutoFocus(true);

  const handleChange = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    // Clear error on change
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
    // go through the serializer, so a value that only reformats ("25" → 25)
    // doesn't count as a change. A column the record doesn't hold yet shows
    // its default (or an unchecked box); that value isn't stored, so it is
    // sent whenever it isn't empty.
    const { data: baseline } = serializeRecordFields(columns, initialValues);
    const changed: Record<string, unknown> = {};
    for (const col of columns) {
      const key = col.normalizedKey;
      const value = serializedData[key];
      const unstored = !(key in normalizedData);
      if (
        unstored
          ? value !== null && value !== undefined
          : JSON.stringify(value) !== JSON.stringify(baseline[key])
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
        {columns.map((col, i) => (
          <DynamicRecordField
            key={col.normalizedKey}
            column={col}
            value={values[col.normalizedKey]}
            onChange={handleChange}
            onBlur={() => handleBlur(col.normalizedKey)}
            error={errors[col.normalizedKey]}
            touched={touched[col.normalizedKey]}
            inputRef={i === 0 ? firstRef : undefined}
            disabled={isPending}
          />
        ))}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export const EditEntityRecordDialog: React.FC<EditEntityRecordDialogProps> = ({
  open,
  onClose,
  columns,
  normalizedData,
  onSubmit,
  isPending = false,
  serverError,
}) => {
  if (!open) return null;

  return (
    <EditForm
      key={JSON.stringify(normalizedData)}
      columns={columns}
      normalizedData={normalizedData}
      onSubmit={onSubmit}
      onClose={onClose}
      isPending={isPending}
      serverError={serverError}
    />
  );
};
