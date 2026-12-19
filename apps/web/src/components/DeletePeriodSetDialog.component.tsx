import React from "react";

import {
  PeriodSetInUseDetailsSchema,
  type PeriodSetInUseDetails,
  type PeriodSetSummary,
} from "@portalai/core/contracts";
import {
  GatedButton,
  LinkList,
  Modal,
  pendingGate,
  Stack,
  Typography,
  type ActionGate,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { RouterLink } from "./RouterLink.component";
import { sdk } from "../api/sdk";
import { periodSetSaveKeys } from "../api/period-sets.api";
import {
  toServerError,
  type ApiError,
  type ServerError,
} from "../utils/api.util";
import { periodSetReferrerHref } from "../utils/period-set-display.util";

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
  /** The router's link for the pins and views in the in-use list; a plain
   *  `<a>` otherwise. */
  linkComponent?: React.ElementType;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms deleting a period set (#1350). A set that pins, views or other
 * sets use can't be deleted; a refusal lists what uses it, naming only what
 * the caller can read, linking the pins and views so they can be changed,
 * and holds Delete until the dialog is opened again.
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
  linkComponent,
  onConfirm,
  onClose,
}) => {
  const blocked =
    !!inUse && (inUse.referrers.length > 0 || inUse.hiddenCount > 0);
  const linked = (inUse?.referrers ?? []).flatMap((r) => {
    const href = periodSetReferrerHref(r);
    return href
      ? [
          {
            id: `${r.type}:${r.id}`,
            href,
            primary: r.name,
            secondary: REFERRER_LABELS[r.type],
          },
        ]
      : [];
  });
  const sets = (inUse?.referrers ?? []).filter(
    (r) => periodSetReferrerHref(r) === null
  );
  const hidden = inUse?.hiddenCount ?? 0;
  const deleteGate: ActionGate = isPending
    ? pendingGate(true, "Deleting…")
    : blocked
      ? { kind: "disable", reason: "Remove these uses first" }
      : { kind: "allow" };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Delete ${setName}`}
      maxWidth="sm"
      fullWidth
      pending={isPending}
      submitDisabled={isPending || blocked}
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
            gate={deleteGate}
          >
            {isPending ? "Deleting…" : "Delete"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <Typography variant="body1">
          {isFiscalYear
            ? `${setName} is your fiscal year. After it's deleted, your fiscal year runs January to December, and fiscal periods follow the calendar year. This cannot be undone.`
            : `${setName} and its periods are deleted. This cannot be undone.`}
        </Typography>
        <FormAlert serverError={serverError ?? null} />
        {blocked ? (
          <Stack spacing={1}>
            <Typography variant="body2" component="h3">
              Used by
            </Typography>
            {linked.length > 0 ? (
              <LinkList
                aria-label={`Pins and views that use ${setName}`}
                items={linked}
                linkComponent={linkComponent}
              />
            ) : null}
            {sets.length > 0 ? (
              <Typography variant="body2">
                {`${sets.length === 1 ? "Period set" : "Period sets"}: ${sets.map((s) => s.name).join(", ")}`}
              </Typography>
            ) : null}
            {hidden > 0 ? (
              <Typography variant="body2">
                {linked.length + sets.length > 0
                  ? `and ${hidden} more you can't see`
                  : `${hidden} ${hidden === 1 ? "item" : "items"} you can't see`}
              </Typography>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Modal>
  );
};

export interface DeletePeriodSetDialogProps {
  open: boolean;
  /** The set to delete; null while closed. */
  set: PeriodSetSummary | null;
  onClose: () => void;
}

/** Deletes a period set (#1350). A `409 PERIOD_SET_IN_USE` stays in the
 *  dialog with what uses the set; opening it again starts afresh. */
export const DeletePeriodSetDialog: React.FC<DeletePeriodSetDialogProps> = ({
  open,
  set,
  onClose,
}) => {
  const remove = sdk.periodSets.remove();

  const handleClose = () => {
    remove.reset();
    onClose();
  };

  const handleConfirm = () => {
    if (!set) return;
    remove
      .mutateAsync(
        { id: set.id },
        {
          invalidate: periodSetSaveKeys(),
          toast: { success: "Period set deleted" },
        }
      )
      .then(handleClose, () => undefined);
  };

  const error = remove.error as ApiError | null;
  const inUse =
    error?.code === "PERIOD_SET_IN_USE"
      ? (PeriodSetInUseDetailsSchema.safeParse(error.details).data ?? null)
      : null;

  return (
    <DeletePeriodSetDialogUI
      open={open}
      setName={set?.name ?? ""}
      isFiscalYear={set?.isFiscalYear ?? false}
      inUse={inUse}
      isPending={remove.isPending}
      serverError={toServerError(remove.error)}
      linkComponent={RouterLink}
      onConfirm={handleConfirm}
      onClose={handleClose}
    />
  );
};
