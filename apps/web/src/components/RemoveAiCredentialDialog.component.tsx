import React from "react";

import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";

export interface RemoveAiCredentialDialogUIProps {
  open: boolean;
  /** The account to remove, e.g. "Acme Anthropic key". */
  accountName: string;
  /** Names of the features that run on it; a removal is refused while
   *  any do, and the dialog says so before the user tries. */
  usedBy: string[];
  isPending: boolean;
  /** The removal's failure, e.g. the account is still in use. */
  serverError?: ServerError | null;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms removing a provider account (#1181). The key is deleted for
 * good. An account a feature runs on can't be removed: move those features
 * to another account first.
 */
export const RemoveAiCredentialDialogUI: React.FC<
  RemoveAiCredentialDialogUIProps
> = ({
  open,
  accountName,
  usedBy,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => (
  <Modal
    describeContent
    open={open}
    onClose={onClose}
    title={`Remove ${accountName}`}
    maxWidth="sm"
    fullWidth
    pending={isPending}
    submitDisabled={isPending}
    onSubmit={onConfirm}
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
          color="error"
          onClick={onConfirm}
          gate={pendingGate(isPending, "Removing…")}
        >
          {isPending ? "Removing…" : "Remove"}
        </GatedButton>
      </Stack>
    }
  >
    <Stack spacing={2}>
      <Typography variant="body1">
        {`The key for ${accountName} is deleted and can't be recovered.`}
      </Typography>
      {usedBy.length > 0 ? (
        <Typography variant="body2">
          {`${usedBy.join(", ")} ${
            usedBy.length === 1 ? "runs" : "run"
          } on this account. Move ${
            usedBy.length === 1 ? "it" : "them"
          } to another account before removing it.`}
        </Typography>
      ) : null}
      <FormAlert serverError={serverError ?? null} />
    </Stack>
  </Modal>
);
