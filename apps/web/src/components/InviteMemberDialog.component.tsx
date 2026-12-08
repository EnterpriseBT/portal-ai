import React, { useState } from "react";

import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";

import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import {
  InviteCreateRequestSchema,
  type InviteCreateRequest,
} from "@portalai/core/contracts";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";

/** Invitable roles — `owner` is excluded (ownership transfer is out of scope). */
type InvitableRole = InviteCreateRequest["role"];

interface InviteFormState {
  email: string;
  role: InvitableRole;
  /** The checkbox: ticked by default, sent only while email is enabled. */
  sendEmail: boolean;
}

// #1184: emailing is offered, ticked, whenever the server can send. The form
// doesn't depend on `emailEnabled`, so the list query settling while the user
// types never resets it.
const initialForm = (): InviteFormState => ({
  email: "",
  role: "member",
  sendEmail: true,
});

const toRequest = (form: InviteFormState, emailEnabled: boolean) => ({
  ...form,
  sendEmail: emailEnabled && form.sendEmail,
});

const validateForm = (form: InviteFormState): FormErrors => {
  const result = validateWithSchema(InviteCreateRequestSchema, form);
  return result.success ? {} : result.errors;
};

export interface InviteMemberDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (req: InviteCreateRequest) => void;
  isPending: boolean;
  serverError: ServerError | null;
  /** Whether this server can send email (#1184): offers "Email the
   *  invitation" when it can, and says the link is the only way when not. */
  emailEnabled: boolean;
}

/**
 * Invite-a-member dialog (#585) — Form & Dialog pattern, validated against
 * `InviteCreateRequestSchema` (email, role and the email choice; `owner` is
 * not invitable). When the server can send email, "Email the invitation" is
 * ticked by default (#1184); either way the parent surfaces the returned
 * invite link. Stays open on a server error so the message (e.g. seat cap,
 * already a member) is readable.
 */
export const InviteMemberDialog: React.FC<InviteMemberDialogProps> = ({
  open,
  onClose,
  onSubmit,
  isPending,
  serverError,
  emailEnabled,
}) => {
  const [form, setForm] = useState<InviteFormState>(initialForm);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const emailRef = useDialogAutoFocus(open);

  React.useEffect(() => {
    if (open) {
      setForm(initialForm());
      setErrors({});
      setTouched({});
    }
  }, [open]);

  const handleChange = (field: "email" | "role", value: string) => {
    const next = { ...form, [field]: value } as InviteFormState;
    setForm(next);
    if (touched[field]) setErrors(validateForm(next));
  };

  const handleBlur = (field: keyof InviteFormState) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors(validateForm(form));
  };

  const handleSubmit = () => {
    setTouched({ email: true, role: true });
    // Send the parsed value, so the contract's normalization (a trimmed
    // email) is the only one (#1101).
    const result = validateWithSchema(
      InviteCreateRequestSchema,
      toRequest(form, emailEnabled)
    );
    setErrors(result.success ? {} : result.errors);
    if (!result.success) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    onSubmit(result.data);
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="Invite a member"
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
            {isPending ? "Inviting..." : "Invite"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2.5} sx={{ pt: 1 }}>
        <TextField
          inputRef={emailRef}
          label="Email"
          type="email"
          value={form.email}
          onChange={(e) => handleChange("email", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("email"))}
          error={touched.email && !!errors.email}
          helperText={touched.email && errors.email}
          slotProps={{
            htmlInput: { "aria-invalid": touched.email && !!errors.email },
          }}
          required
          fullWidth
        />
        <TextField
          select
          label="Role"
          value={form.role}
          onChange={(e) => handleChange("role", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("role"))}
          error={touched.role && !!errors.role}
          helperText={touched.role && errors.role}
          slotProps={{
            htmlInput: { "aria-invalid": touched.role && !!errors.role },
          }}
          fullWidth
        >
          <MenuItem value="member">member</MenuItem>
          <MenuItem value="admin">admin</MenuItem>
        </TextField>
        {emailEnabled ? (
          <FormControlLabel
            control={
              <Checkbox
                checked={form.sendEmail}
                onChange={(e) =>
                  setForm({ ...form, sendEmail: e.target.checked })
                }
              />
            }
            label="Email the invitation"
          />
        ) : (
          <Typography variant="body2" color="text.secondary">
            Email is off on this server. You&apos;ll get a link to share with
            them yourself.
          </Typography>
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
