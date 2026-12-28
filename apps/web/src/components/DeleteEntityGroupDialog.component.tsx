import React from "react";

import Alert from "@mui/material/Alert";
import type { EntityGroupImpactResponsePayload } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { ImpactSummaryUI } from "./ImpactSummary.component";
import type { ServerError } from "../utils/api.util";

export interface DeleteEntityGroupDialogProps {
  open: boolean;
  onClose: () => void;
  entityGroupName: string;
  onConfirm: () => void;
  isPending?: boolean;
  impact?: EntityGroupImpactResponsePayload | null;
  isLoadingImpact?: boolean;
  serverError?: ServerError | null;
}

export const DeleteEntityGroupDialog: React.FC<
  DeleteEntityGroupDialogProps
> = ({
  open,
  onClose,
  entityGroupName,
  onConfirm,
  isPending = false,
  impact,
  isLoadingImpact = false,
  serverError,
}) => {
  const deleteDisabled = isPending || isLoadingImpact;

  return (
    <Modal
      pending={isPending}
      submitDisabled={deleteDisabled}
      open={open}
      onClose={onClose}
      title="Delete Entity Group"
      maxWidth="sm"
      fullWidth
      onSubmit={() => {
        if (!deleteDisabled) onConfirm();
      }}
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
            onClick={() => {
              if (!deleteDisabled) onConfirm();
            }}
            gate={pendingGate(isPending, "Deleting…")}
            disabled={deleteDisabled}
          >
            {isPending ? "Deleting..." : "Delete"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body1">
          Are you sure you want to delete <strong>{entityGroupName}</strong>?
        </Typography>

        <ImpactSummaryUI
          items={
            impact
              ? [{ count: impact.entityGroupMembers, label: "group members" }]
              : null
          }
          isLoading={isLoadingImpact}
        />

        <Alert severity="warning">
          This action will permanently delete this entity group and all its
          members. This cannot be undone.
        </Alert>
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
