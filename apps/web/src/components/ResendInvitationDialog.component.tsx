import React, { useState } from "react";

import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";

import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import { FormAlert } from "./FormAlert.component";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import type { ServerError } from "../utils/api.util";

export interface ResendInvitationDialogUIProps {
  open: boolean;
  onClose: () => void;
  /** The invitee's address; null while no invitation is chosen. */
  email: string | null;
  /** Resend, emailing the new link when `sendEmail` is set. */
  onConfirm: (sendEmail: boolean) => void;
  isPending: boolean;
  serverError?: ServerError | null;
}

/**
 * Confirm a resend on a server that can send email (#1184). A resend makes a
 * new link and the old one stops working, so the choice to email the new one
 * is made here, ticked by default. With email off, Members resends at once,
 * with no dialog. The assistant's invitation block asks here too before its
 * "Get invite link" replaces a link that may already be in the invitee's
 * inbox. Stays open on error so the server message is readable.
 */
export const ResendInvitationDialogUI: React.FC<
  ResendInvitationDialogUIProps
> = ({ open, onClose, email, onConfirm, isPending, serverError }) => {
  const [sendEmail, setSendEmail] = useState(true);
  const checkboxRef = useDialogAutoFocus(open);

  React.useEffect(() => {
    if (open) setSendEmail(true);
  }, [open]);

  const handleConfirm = () => onConfirm(sendEmail);

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="Resend invitation"
      maxWidth="sm"
      fullWidth
      onSubmit={handleConfirm}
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
            onClick={handleConfirm}
            gate={pendingGate(isPending, "Resending…")}
          >
            {isPending ? "Resending..." : "Resend"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <Typography>
          Make a new invite link for{" "}
          <strong>{email ?? "this invitation"}</strong>? The current link stops
          working.
        </Typography>
        <FormControlLabel
          control={
            <Checkbox
              inputRef={checkboxRef}
              checked={sendEmail}
              onChange={(e) => setSendEmail(e.target.checked)}
            />
          }
          label="Email the new link"
        />
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
