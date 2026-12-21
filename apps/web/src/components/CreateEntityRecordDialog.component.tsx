import React, { useState } from "react";

import type {
  EntityRecordCreateRequestBody,
  ResolvedColumn,
} from "@portalai/core/contracts";
import { GatedButton, Modal, pendingGate, Stack } from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";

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

export interface CreateEntityRecordDialogProps {
  open: boolean;
  onClose: () => void;
  columns: ResolvedColumn[];
  /** The zone a date and time is entered in (#1407). */
  zone: DisplayZone;
  onSubmit: (body: EntityRecordCreateRequestBody) => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}

const CreateForm: React.FC<{
  columns: ResolvedColumn[];
  zone: DisplayZone;
  onSubmit: (body: EntityRecordCreateRequestBody) => void;
  onClose: () => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}> = ({ columns, zone, onSubmit, onClose, isPending = false, serverError }) => {
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    initializeRecordFields(columns)
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const firstRef = useDialogAutoFocus(true);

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

    onSubmit({ normalizedData: serializedData });
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open
      onClose={onClose}
      title="New Record"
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
            {isPending ? "Creating..." : "Create"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        {columns.map((col, i) => (
          <DynamicRecordField
            zone={zone}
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

export const CreateEntityRecordDialog: React.FC<
  CreateEntityRecordDialogProps
> = ({
  open,
  onClose,
  columns,
  zone,
  onSubmit,
  isPending = false,
  serverError,
}) => {
  if (!open) return null;

  return (
    <CreateForm
      key="create-record"
      columns={columns}
      zone={zone}
      onSubmit={onSubmit}
      onClose={onClose}
      isPending={isPending}
      serverError={serverError}
    />
  );
};
