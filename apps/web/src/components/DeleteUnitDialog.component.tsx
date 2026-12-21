import React from "react";

import {
  UnitInUseDetailsSchema,
  type UnitInUseDetails,
} from "@portalai/core/contracts";
import type { OrgUnit } from "@portalai/core/models";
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
import { unitSaveKeys } from "../api/units.api";
import {
  toServerError,
  type ApiError,
  type ServerError,
} from "../utils/api.util";

export interface DeleteUnitDialogUIProps {
  open: boolean;
  /** The unit to delete, e.g. "Desks". */
  unitLabel: string;
  /** The columns using it, from a refused delete: those the caller can read
   *  by name, the rest counted. */
  inUse?: UnitInUseDetails | null;
  isPending: boolean;
  serverError?: ServerError | null;
  /** The router's link for the columns in the in-use list. */
  linkComponent?: React.ElementType;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms deleting an organization's unit (#1349). A unit that columns use
 * can't be deleted; a refusal lists those columns, naming only the ones the
 * caller can read and linking them so their unit can be changed, and holds
 * Delete until the dialog is opened again.
 */
export const DeleteUnitDialogUI: React.FC<DeleteUnitDialogUIProps> = ({
  open,
  unitLabel,
  inUse,
  isPending,
  serverError,
  linkComponent,
  onConfirm,
  onClose,
}) => {
  const referrers = inUse?.referrers ?? [];
  const hidden = inUse?.hiddenCount ?? 0;
  const blocked = referrers.length > 0 || hidden > 0;
  const deleteGate: ActionGate = isPending
    ? pendingGate(true, "Deleting…")
    : blocked
      ? { kind: "disable", reason: "Change these columns' unit first" }
      : { kind: "allow" };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Delete ${unitLabel}`}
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
          {`${unitLabel} is removed from the units columns can pick. This cannot be undone.`}
        </Typography>
        <FormAlert serverError={serverError ?? null} />
        {blocked ? (
          <Stack spacing={1}>
            <Typography variant="body2" component="h3">
              Used by
            </Typography>
            {referrers.length > 0 ? (
              <LinkList
                aria-label={`Columns that use ${unitLabel}`}
                items={referrers.map((r) => ({
                  id: r.id,
                  href: `/column-definitions/${r.id}`,
                  primary: r.name,
                  secondary: "Column",
                }))}
                linkComponent={linkComponent}
              />
            ) : null}
            {hidden > 0 ? (
              <Typography variant="body2">
                {referrers.length > 0
                  ? `and ${hidden} more you can't see`
                  : `${hidden} ${hidden === 1 ? "column" : "columns"} you can't see`}
              </Typography>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Modal>
  );
};

export interface DeleteUnitDialogProps {
  open: boolean;
  unit: OrgUnit | null;
  onClose: () => void;
}

/** Deletes a unit (#1349); a refusal lists the columns that use it. */
export const DeleteUnitDialog: React.FC<DeleteUnitDialogProps> = ({
  open,
  unit,
  onClose,
}) => {
  const remove = sdk.units.remove();

  const handleClose = () => {
    remove.reset();
    onClose();
  };

  const handleConfirm = () => {
    if (!unit) return;
    remove
      .mutateAsync(
        { id: unit.id },
        { invalidate: unitSaveKeys(), toast: { success: "Unit deleted" } }
      )
      .then(handleClose, () => undefined);
  };

  const error = remove.error as ApiError | null;
  const inUse =
    error?.code === "UNIT_IN_USE"
      ? (UnitInUseDetailsSchema.safeParse(error.details).data ?? null)
      : null;

  return (
    <DeleteUnitDialogUI
      open={open}
      unitLabel={unit?.label ?? ""}
      inUse={inUse}
      isPending={remove.isPending}
      serverError={toServerError(remove.error)}
      linkComponent={RouterLink}
      onConfirm={handleConfirm}
      onClose={handleClose}
    />
  );
};
