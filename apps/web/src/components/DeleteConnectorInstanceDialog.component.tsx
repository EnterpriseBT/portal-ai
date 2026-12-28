import React from "react";

import Alert from "@mui/material/Alert";
import type { ConnectorInstanceImpact } from "@portalai/core/contracts";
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

export interface DeleteConnectorInstanceDialogProps {
  open: boolean;
  onClose: () => void;
  connectorInstanceName: string;
  onConfirm: () => void;
  isPending?: boolean;
  impact?: ConnectorInstanceImpact | null;
  isLoadingImpact?: boolean;
  serverError?: ServerError | null;
}

const IMPACT_LABELS: { key: keyof ConnectorInstanceImpact; label: string }[] = [
  { key: "connectorEntities", label: "connector entities" },
  { key: "entityRecords", label: "entity records" },
  { key: "fieldMappings", label: "field mappings" },
  { key: "entityTagAssignments", label: "tag assignments" },
  { key: "entityGroupMembers", label: "group memberships" },
  { key: "stations", label: "stations will be unlinked" },
  { key: "curatedViews", label: "curated views" },
];

export const DeleteConnectorInstanceDialog: React.FC<
  DeleteConnectorInstanceDialogProps
> = ({
  open,
  onClose,
  connectorInstanceName,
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
      title="Delete Connector Instance"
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
          Are you sure you want to delete{" "}
          <strong>{connectorInstanceName}</strong>?
        </Typography>

        <ImpactSummaryUI
          items={
            impact
              ? IMPACT_LABELS.map(({ key, label }) => ({
                  count: impact[key],
                  label,
                }))
              : null
          }
          isLoading={isLoadingImpact}
        />

        <Alert severity="warning">
          This action will permanently delete all associated data listed above.
          This cannot be undone.
        </Alert>
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
