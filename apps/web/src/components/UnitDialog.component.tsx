import React, { useState } from "react";

import TextField from "@mui/material/TextField";

import {
  UnitCreateRequestBodySchema,
  type UnitCreateRequestBody,
} from "@portalai/core/contracts";
import type { OrgUnit } from "@portalai/core/models";
import {
  GatedButton,
  Modal,
  NumberText,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { sdk } from "../api/sdk";
import { unitSaveKeys } from "../api/units.api";
import { toServerError, type ServerError } from "../utils/api.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";

export interface UnitDialogUIProps {
  open: boolean;
  /** The unit being renamed; null adds a new one. */
  editing: UnitCreateRequestBody | null;
  isPending: boolean;
  serverError?: ServerError | null;
  onSubmit: (body: UnitCreateRequestBody) => void;
  onClose: () => void;
}

type Field = keyof UnitCreateRequestBody;
const EMPTY: UnitCreateRequestBody = { key: "", label: "", suffix: "" };

/**
 * Adds or renames an organization's unit (#1349). A key is what columns and
 * queries name, so it's set once; the label and the suffix shown after values
 * can change.
 */
export const UnitDialogUI: React.FC<UnitDialogUIProps> = ({
  open,
  editing,
  isPending,
  serverError,
  onSubmit,
  onClose,
}) => {
  const [form, setForm] = useState<UnitCreateRequestBody>(editing ?? EMPTY);
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const firstRef = useDialogAutoFocus(open);
  const labelKey = useLabelKey({ resetToken: open, locked: !!editing });

  const validate = (value: UnitCreateRequestBody) =>
    validateWithSchema(UnitCreateRequestBodySchema, value);

  const handleChange = (field: Field, value: string) => {
    if (field === "key") labelKey.keyEdited(value);
    const next = { ...form, [field]: value };
    if (field === "label") {
      const key = labelKey.keyForLabel(value);
      if (key !== undefined) next.key = key;
    }
    setForm(next);
    const result = validate(next);
    setErrors(result.success ? {} : result.errors);
  };

  const handleBlur = (field: Field) => {
    setTouched((t) => ({ ...t, [field]: true }));
    const result = validate(form);
    setErrors(result.success ? {} : result.errors);
  };

  const handleSubmit = () => {
    setTouched({ key: true, label: true, suffix: true });
    const result = validate(form);
    if (!result.success) {
      setErrors(result.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    setErrors({});
    onSubmit(result.data);
  };

  const fieldProps = (field: Field) => ({
    value: form[field],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      handleChange(field, e.target.value),
    onBlur: blurUnlessDialogControl(() => handleBlur(field)),
    error: !!touched[field] && !!errors[field],
    helperText: touched[field] && errors[field],
    slotProps: {
      htmlInput: { "aria-invalid": !!touched[field] && !!errors[field] },
    },
    required: true,
    fullWidth: true,
  });

  const suffix = form.suffix.trim();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.label}` : "Add unit"}
      maxWidth="sm"
      fullWidth
      pending={isPending}
      submitDisabled={isPending}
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
            {isPending ? "Saving…" : editing ? "Save" : "Add unit"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <TextField
          {...fieldProps("label")}
          inputRef={firstRef}
          label="Name"
          placeholder="Desks"
        />
        <TextField
          {...fieldProps("key")}
          label="Key"
          placeholder="desk"
          disabled={!!editing}
          helperText={
            (touched.key && errors.key) ||
            (editing
              ? "A unit's key can't change."
              : labelKey.following
                ? `${KEY_FOLLOWS_LABEL_HELPER} Queries and formulas use it, and it can't change later.`
                : "The name queries and formulas use. It can't change later.")
          }
        />
        <TextField
          {...fieldProps("suffix")}
          label="Shown after values"
          placeholder="desks"
        />
        {suffix && (
          <Typography variant="body2" color="text.secondary">
            Shows as{" "}
            <NumberText
              value="1200"
              display={{
                scale: 0,
                unit: {
                  currency: null,
                  named: { key: form.key, label: form.label, suffix },
                  label: suffix,
                },
              }}
            />
          </Typography>
        )}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export interface UnitDialogProps {
  open: boolean;
  /** The unit being renamed; null adds a new one. */
  editing: OrgUnit | null;
  onClose: () => void;
  /** Called with the saved unit, before the dialog closes. */
  onSaved?: (unit: OrgUnit) => void;
}

/** Adds or renames a unit (#1349): its create or update, refreshing the units
 *  and the column definitions that show the unit's label. */
export const UnitDialog: React.FC<UnitDialogProps> = ({
  open,
  editing,
  onClose,
  onSaved,
}) => {
  const create = sdk.units.create();
  const update = sdk.units.update();

  const handleClose = () => {
    create.reset();
    update.reset();
    onClose();
  };

  const handleSubmit = (body: UnitCreateRequestBody) => {
    const options = {
      invalidate: unitSaveKeys(),
      toast: { success: editing ? "Unit saved" : "Unit added" },
    };
    const saved = editing
      ? update.mutateAsync(
          { id: editing.id, body: { label: body.label, suffix: body.suffix } },
          options
        )
      : create.mutateAsync(body, options);
    saved.then(
      ({ unit }) => {
        onSaved?.(unit);
        handleClose();
      },
      () => undefined
    );
  };

  return (
    <UnitDialogUI
      key={`${open}-${editing?.id ?? "new"}`}
      open={open}
      editing={
        editing
          ? { key: editing.key, label: editing.label, suffix: editing.suffix }
          : null
      }
      isPending={editing ? update.isPending : create.isPending}
      serverError={
        editing ? toServerError(update.error) : toServerError(create.error)
      }
      onSubmit={handleSubmit}
      onClose={handleClose}
    />
  );
};
