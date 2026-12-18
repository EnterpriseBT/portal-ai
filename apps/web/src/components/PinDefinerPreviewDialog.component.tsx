import React from "react";

import type { PinDefinerPreviewSide } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { PinDefinerPreviewSideUI } from "./PinDefinerPreviewSide.component";
import type { ServerError } from "../utils/api.util";

export interface PinDefinerPreviewDialogUIProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** Whose access it runs with now ("Ana", "Finance analysts", "each viewer"). */
  currentName: string;
  /** Whose access it would run with. */
  targetName: string;
  /** The sample as it reads now; null while loading. */
  before: PinDefinerPreviewSide | null;
  /** The sample as it would read; null while loading. */
  after: PinDefinerPreviewSide | null;
  isPending?: boolean;
  serverError?: ServerError | null;
}

/**
 * #1248: what a pin's readers would see before and after a change of whose
 * access it runs with, side by side, confirmed here.
 */
export const PinDefinerPreviewDialogUI: React.FC<
  PinDefinerPreviewDialogUIProps
> = ({
  open,
  onClose,
  onConfirm,
  currentName,
  targetName,
  before,
  after,
  isPending = false,
  serverError,
}) => {
  const loading = before === null || after === null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Change whose access this pin runs with"
      maxWidth="lg"
      fullWidth
      onSubmit={onConfirm}
      submitDisabled={loading}
      pending={isPending}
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
            gate={
              isPending
                ? pendingGate(true, "Saving…")
                : loading
                  ? { kind: "disable", reason: "Loading the preview" }
                  : { kind: "allow" }
            }
            data-testid="pin-definer-confirm"
          >
            {isPending ? "Saving…" : "Confirm"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2">
          Everyone who can read this pin will see its data as{" "}
          <strong>{targetName}</strong>{" "}
          {targetName === "each viewer" ? "can read it" : "sees it"}. Here is a
          sample of each.
        </Typography>
        <Stack direction={{ xs: "column", md: "row" }} spacing={2}>
          <PinDefinerPreviewSideUI
            heading={`Now, as ${currentName}`}
            side={before}
          />
          <PinDefinerPreviewSideUI
            heading={`After, as ${targetName}`}
            side={after}
          />
        </Stack>
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
