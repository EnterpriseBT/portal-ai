import React, { useState } from "react";

import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { z } from "zod";

import type { RoleRef } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";

export interface BulkMemberRoleDialogProps {
  open: boolean;
  mode: "add" | "remove";
  /** Members selected. */
  count: number;
  roles: RoleRef[];
  isPending: boolean;
  serverError: ServerError | null;
  onSubmit: (roleSlug: string) => void;
  onClose: () => void;
}

const RoleSchema = z.object({ roleSlug: z.string().min(1, "Choose a role") });

/**
 * #1304: add a role to, or remove one from, the selected members. Each
 * member is changed as the single role editor changes them; one who already
 * has (or lacks) the role is skipped.
 */
export const BulkMemberRoleDialog: React.FC<BulkMemberRoleDialogProps> = ({
  open,
  mode,
  count,
  roles,
  isPending,
  serverError,
  onSubmit,
  onClose,
}) => {
  const [roleSlug, setRoleSlug] = useState("");
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const inputRef = useDialogAutoFocus(open);

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setRoleSlug("");
      setTouched(false);
      setErrors({});
    }
  }

  const validate = (slug: string): FormErrors => {
    const result = validateWithSchema(RoleSchema, { roleSlug: slug });
    return result.success ? {} : result.errors;
  };
  const showError = touched && !!errors.roleSlug;
  const members = `${count.toLocaleString()} ${count === 1 ? "member" : "members"}`;

  const handleSubmit = () => {
    if (isPending) return;
    const next = validate(roleSlug);
    setErrors(next);
    setTouched(true);
    if (next.roleSlug) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    onSubmit(roleSlug);
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title={mode === "add" ? "Add a role" : "Remove a role"}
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
            {isPending
              ? "Starting…"
              : mode === "add"
                ? "Add role"
                : "Remove role"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography>
          {mode === "add"
            ? `Add a role to ${members}. A member who already has it is skipped.`
            : `Remove a role from ${members}. A member without it is skipped.`}
        </Typography>
        <TextField
          select
          required
          label="Role"
          value={roleSlug}
          inputRef={inputRef}
          onChange={(e) => {
            setRoleSlug(e.target.value);
            if (touched) setErrors(validate(e.target.value));
          }}
          onBlur={blurUnlessDialogControl(() => {
            setTouched(true);
            setErrors(validate(roleSlug));
          })}
          error={showError}
          helperText={showError ? errors.roleSlug : " "}
          disabled={isPending}
          fullWidth
          slotProps={{ htmlInput: { "aria-invalid": showError } }}
        >
          {roles.map((r) => (
            <MenuItem key={r.slug} value={r.slug}>
              {r.name}
            </MenuItem>
          ))}
        </TextField>
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
