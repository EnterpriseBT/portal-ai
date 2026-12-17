import React, { useState } from "react";

import TextField from "@mui/material/TextField";
import { z } from "zod";

import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import type { ServerError } from "../utils/api.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";

export interface ConfirmBulkActionDialogProps {
  open: boolean;
  title: string;
  /** What will happen, with the count: "Delete 12 records from Contacts?" */
  message: React.ReactNode;
  confirmLabel: string;
  /** The confirm button's label while the start is in flight. */
  pendingLabel: string;
  /** Red confirm for an action that removes rows. */
  destructive?: boolean;
  /** #1304: when set, the user types it to confirm (an all-matching delete
   *  asks for the entity's name). */
  typedConfirmation?: string | null;
  /** Further controls for the action's input (resend's "Email the new links"). */
  children?: React.ReactNode;
  isPending: boolean;
  serverError: ServerError | null;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * #1304: confirms a bulk action on a selection, naming the count. Pure UI:
 * the table's container starts the action and closes it on success.
 */
export const ConfirmBulkActionDialog: React.FC<
  ConfirmBulkActionDialogProps
> = ({
  open,
  title,
  message,
  confirmLabel,
  pendingLabel,
  destructive = false,
  typedConfirmation = null,
  children,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => {
  const typed = typedConfirmation !== null && typedConfirmation !== "";
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const inputRef = useDialogAutoFocus(open && typed);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setValue("");
      setTouched(false);
      setErrors({});
    }
  }

  const validate = (candidate: string): FormErrors => {
    if (!typed) return {};
    const schema = z.object({
      confirmation: z
        .string()
        .refine((v) => v.trim() === typedConfirmation.trim(), {
          message: `Enter "${typedConfirmation}" exactly to confirm`,
        }),
    });
    const result = validateWithSchema(schema, { confirmation: candidate });
    return result.success ? {} : result.errors;
  };

  const showError = touched && !!errors.confirmation;

  const handleSubmit = () => {
    if (isPending) return;
    const nextErrors = validate(value);
    setErrors(nextErrors);
    setTouched(true);
    if (nextErrors.confirmation) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    onConfirm();
  };

  return (
    <Modal
      describeContent={!typed && !children}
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
            color={destructive ? "error" : "primary"}
            onClick={handleSubmit}
            gate={pendingGate(isPending, pendingLabel)}
          >
            {isPending ? pendingLabel : confirmLabel}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography>{message}</Typography>
        {children}
        {typed && (
          <TextField
            inputRef={inputRef}
            required
            label={`Type "${typedConfirmation}" to confirm`}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (touched) setErrors(validate(e.target.value));
            }}
            onBlur={blurUnlessDialogControl(() => {
              setTouched(true);
              setErrors(validate(value));
            })}
            error={showError}
            helperText={showError ? errors.confirmation : " "}
            disabled={isPending}
            fullWidth
            slotProps={{ htmlInput: { "aria-invalid": showError } }}
          />
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
