import React from "react";

import Alert from "@mui/material/Alert";
import type { ConnectorEntityImpactResponsePayload } from "@portalai/core/contracts";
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

export interface DeleteConnectorEntityDialogProps {
  open: boolean;
  onClose: () => void;
  connectorEntityLabel: string;
  onConfirm: () => void;
  isPending?: boolean;
  impact?: ConnectorEntityImpactResponsePayload | null;
  isLoadingImpact?: boolean;
  serverError?: ServerError | null;
}

const IMPACT_LABELS: {
  key: keyof ConnectorEntityImpactResponsePayload;
  label: string;
}[] = [
  { key: "entityRecords", label: "entity records" },
  { key: "fieldMappings", label: "field mappings" },
  { key: "entityTagAssignments", label: "tag assignments" },
  { key: "entityGroupMembers", label: "group memberships" },
  { key: "refFieldMappings", label: "reference field mappings" },
  { key: "curatedViews", label: "curated views" },
];

export const DeleteConnectorEntityDialog: React.FC<
  DeleteConnectorEntityDialogProps
> = ({
  open,
  onClose,
  connectorEntityLabel,
  onConfirm,
  isPending = false,
  impact,
  isLoadingImpact,
  serverError,
}) => {
  const hasBlockingDeps = impact && impact.refFieldMappings > 0;
  const deleteDisabled = isPending || isLoadingImpact || !!hasBlockingDeps;

  return (
    <Modal
      pending={isPending}
      submitDisabled={deleteDisabled}
      open={open}
      onClose={onClose}
      title="Delete Connector Entity"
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
          <strong>{connectorEntityLabel}</strong>?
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

        {hasBlockingDeps ? (
          <Alert severity="error">
            This entity cannot be deleted because other entities reference it
            via field mappings. Remove or reassign the external references
            before deleting.
          </Alert>
        ) : (
          <Alert severity="warning">
            This action will permanently delete all associated data listed
            above. This cannot be undone.
          </Alert>
        )}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
