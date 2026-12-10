import React from "react";

import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import type { AiModelChange } from "../utils/ai-models-view.util";
import type { ServerError } from "../utils/api.util";

export interface AiModelsSaveDialogUIProps {
  open: boolean;
  changes: AiModelChange[];
  /** True when the agent moves to another provider or account. */
  showContextWarning: boolean;
  isPending: boolean;
  serverError?: ServerError | null;
  onConfirm: () => void;
  onClose: () => void;
}

/** #1170 Decision 7's wording. */
export const CONTEXT_WARNING =
  "Earlier turns stay; the new model may not pick up every detail from them.";

/**
 * Confirms a change to the org's AI models (#1178), listing each change.
 * When the portal agent moves to another provider or account it also warns
 * that existing portal sessions may lose detail.
 */
export const AiModelsSaveDialogUI: React.FC<AiModelsSaveDialogUIProps> = ({
  open,
  changes,
  showContextWarning,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => (
  <Modal
    open={open}
    onClose={onClose}
    title="Save AI model changes"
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
          onClick={onConfirm}
          gate={pendingGate(isPending, "Saving…")}
        >
          {isPending ? "Saving…" : "Save"}
        </GatedButton>
      </Stack>
    }
  >
    <Stack spacing={2}>
      <Typography>
        {changes.length === 1
          ? "This changes the model one feature uses:"
          : `This changes the models ${changes.length} features use:`}
      </Typography>
      <ul aria-label="Changes">
        {changes.map((c) => (
          <li key={c.role}>
            <Typography component="span">
              <strong>{c.name}</strong>: {c.from} → {c.to}
            </Typography>
          </li>
        ))}
      </ul>
      {showContextWarning ? (
        <Typography>
          <strong>Existing portal sessions:</strong> {CONTEXT_WARNING}
        </Typography>
      ) : null}
      <FormAlert serverError={serverError ?? null} />
    </Stack>
  </Modal>
);
