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

export interface ConfirmFiscalYearDialogUIProps {
  open: boolean;
  /** The set that would become the fiscal year, e.g. "Retail calendar". */
  setName: string;
  /** How many sets follow the fiscal year, and so move with it. */
  followerCount: number;
  isPending: boolean;
  serverError?: ServerError | null;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms changing the organization's fiscal year (#1350). The change moves
 * every set that follows it, and what pins, views and the assistant resolve,
 * at once, so it's asked rather than undone.
 */
export const ConfirmFiscalYearDialogUI: React.FC<
  ConfirmFiscalYearDialogUIProps
> = ({
  open,
  setName,
  followerCount,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => (
  <Modal
    open={open}
    onClose={onClose}
    title={`Make ${setName} your fiscal year?`}
    maxWidth="sm"
    fullWidth
    describeContent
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
          onClick={onConfirm}
          gate={pendingGate(isPending, "Saving…")}
        >
          {isPending ? "Saving…" : "Change fiscal year"}
        </GatedButton>
      </Stack>
    }
  >
    <Stack spacing={2}>
      <Typography variant="body1">
        {followerCount > 0
          ? `${followerCount} ${followerCount === 1 ? "set follows" : "sets follow"} the fiscal year and will move with it. Pins, views and the assistant use the new fiscal year straight away.`
          : "Pins, views and the assistant use the new fiscal year straight away."}
      </Typography>
      <FormAlert serverError={serverError ?? null} />
    </Stack>
  </Modal>
);
