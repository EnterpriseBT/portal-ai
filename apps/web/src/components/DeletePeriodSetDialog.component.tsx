import React from "react";

import type { PeriodSetInUseDetails } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";

const REFERRER_LABELS: Record<
  PeriodSetInUseDetails["referrers"][number]["type"],
  string
> = {
  period_set: "Period set",
  pin: "Pin",
  curated_view: "View",
};

export interface DeletePeriodSetDialogUIProps {
  open: boolean;
  /** The set to delete, e.g. "Sprints". */
  setName: string;
  /** Whether it's the organization's fiscal year. */
  isFiscalYear: boolean;
  /** What uses the set, from a refused delete: those the caller can read
   *  by name, the rest counted. */
  inUse?: PeriodSetInUseDetails | null;
  isPending: boolean;
  serverError?: ServerError | null;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms deleting a period set (#1350). A set that pins, views or other
 * sets use can't be deleted; a refusal lists what uses it, naming only what
 * the caller can read.
 */
export const DeletePeriodSetDialogUI: React.FC<
  DeletePeriodSetDialogUIProps
> = ({
  open,
  setName,
  isFiscalYear,
  inUse,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => (
  <Modal
    open={open}
    onClose={onClose}
    title={`Delete ${setName}`}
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
          gate={pendingGate(isPending, "Deleting…")}
        >
          {isPending ? "Deleting…" : "Delete"}
        </GatedButton>
      </Stack>
    }
  >
    <Stack spacing={2}>
      <Typography variant="body1">
        {isFiscalYear
          ? `${setName} is your fiscal year. Once it's deleted, your fiscal year is the calendar year.`
          : `${setName} and its periods are deleted.`}
      </Typography>
      <FormAlert serverError={serverError ?? null} />
      {inUse && (inUse.referrers.length > 0 || inUse.hiddenCount > 0) ? (
        <Stack spacing={1}>
          <Typography variant="body2" component="h3">
            In use by
          </Typography>
          <ul aria-label={`What uses ${setName}`}>
            {inUse.referrers.map((r) => (
              <li key={`${r.type}:${r.id}`}>
                <Typography variant="body2">
                  {`${REFERRER_LABELS[r.type]}: ${r.name}`}
                </Typography>
              </li>
            ))}
            {inUse.hiddenCount > 0 ? (
              <li>
                <Typography variant="body2">
                  {inUse.referrers.length > 0
                    ? `and ${inUse.hiddenCount} you can't see`
                    : `${inUse.hiddenCount} ${inUse.hiddenCount === 1 ? "item" : "items"} you can't see`}
                </Typography>
              </li>
            ) : null}
          </ul>
        </Stack>
      ) : null}
    </Stack>
  </Modal>
);
