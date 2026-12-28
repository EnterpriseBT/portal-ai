import React, { useState } from "react";
import type { ZodType } from "zod";

import { GatedButton, Modal, pendingGate, Stack } from "@portalai/core/ui";
import TextField from "@mui/material/TextField";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";

export interface RenameDialogUIProps {
  /** The dialog's heading, e.g. "Rename Portal". */
  title: string;
  /** The rename request's contract: it trims the name and holds its limits. */
  schema: ZodType<{ name?: string }>;
  open: boolean;
  onClose: () => void;
  currentName: string;
  onSubmit: (name: string) => void;
  isPending: boolean;
  serverError?: ServerError | null;
}

/** The rename form a portal and a pinned result share. */
export const RenameDialogUI: React.FC<RenameDialogUIProps> = ({
  title,
  schema,
  open,
  onClose,
  currentName,
  onSubmit,
  isPending,
  serverError,
}) => {
  const [name, setName] = useState(currentName);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState(false);
  const nameRef = useDialogAutoFocus(open);

  // #801: an unchanged name isn't sent (Save just closes), so one saved before
  // the length limit doesn't block the dialog; only an edited name is checked.
  const validate = (value: string) =>
    value.trim() === currentName
      ? ({ success: true, data: { name: currentName } } as const)
      : validateWithSchema(schema, { name: value });

  const handleSubmit = () => {
    setTouched(true);
    const result = validate(name);
    if (!result.success) {
      setErrors(result.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    // `name` is optional in a PATCH contract, but this dialog always sends
    // one; never fall back to a blank rename.
    const trimmed = result.data.name;
    if (trimmed === undefined) return;
    setErrors({});
    // The schema trims, so a whitespace-only edit reads as unchanged.
    if (trimmed === currentName) {
      onClose();
      return;
    }
    onSubmit(trimmed);
  };

  const handleChange = (value: string) => {
    setName(value);
    if (touched) {
      const result = validate(value);
      setErrors(result.success ? {} : result.errors);
    }
  };

  const handleBlur = () => {
    setTouched(true);
    const result = validate(name);
    setErrors(result.success ? {} : result.errors);
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title={title}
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
        <TextField
          inputRef={nameRef}
          label="Name"
          value={name}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={blurUnlessDialogControl(handleBlur)}
          error={touched && !!errors.name}
          helperText={touched && errors.name}
          slotProps={{
            htmlInput: { "aria-invalid": touched && !!errors.name },
          }}
          required
          fullWidth
        />
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
