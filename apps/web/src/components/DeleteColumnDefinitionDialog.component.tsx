import React from "react";

import Alert from "@mui/material/Alert";
import type { ColumnDefinitionImpactResponsePayload } from "@portalai/core/contracts";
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

export interface DeleteColumnDefinitionDialogProps {
  open: boolean;
  onClose: () => void;
  columnDefinitionLabel: string;
  onConfirm: () => void;
  isPending?: boolean;
  impact?: ColumnDefinitionImpactResponsePayload | null;
  isLoadingImpact?: boolean;
  serverError?: ServerError | null;
}

const IMPACT_LABELS: {
  key: keyof ColumnDefinitionImpactResponsePayload;
  label: string;
}[] = [
  { key: "fieldMappings", label: "field mappings" },
  { key: "refFieldMappings", label: "reference field mappings" },
  { key: "entityRecords", label: "entity records" },
];

export const DeleteColumnDefinitionDialog: React.FC<
  DeleteColumnDefinitionDialogProps
> = ({
  open,
  onClose,
  columnDefinitionLabel,
  onConfirm,
  isPending = false,
  impact,
  isLoadingImpact,
  serverError,
}) => {
  const hasBlockingDeps =
    impact && (impact.fieldMappings > 0 || impact.refFieldMappings > 0);
  const deleteDisabled = isPending || isLoadingImpact || !!hasBlockingDeps;

  return (
    <Modal
      pending={isPending}
      submitDisabled={deleteDisabled}
      open={open}
      onClose={onClose}
      title="Delete Column Definition"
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
          <strong>{columnDefinitionLabel}</strong>?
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
            This column definition cannot be deleted because it is referenced by
            field mappings. Remove or reassign the dependent field mappings
            before deleting.
          </Alert>
        ) : (
          <Alert severity="warning">
            This action will permanently delete this column definition. This
            cannot be undone.
          </Alert>
        )}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
