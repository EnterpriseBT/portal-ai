import React from "react";

import { isSessionGenerated, type EntityRecord } from "@portalai/core/models";
import {
  DateTimeText,
  MetadataList,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";

import { SessionGeneratedChipUI } from "./SessionGeneratedChip.component";

// ── Types ────────────────────────────────────────────────────────────

export interface EntityRecordMetadataProps {
  record: EntityRecord;
  /** The zone its times show in, with the zone (#1407). */
  zone: DisplayZone;
}

// ── Component ────────────────────────────────────────────────────────

export const EntityRecordMetadata: React.FC<EntityRecordMetadataProps> = ({
  record,
  zone,
}) => {
  const time = (value: number | null | undefined) =>
    value != null ? <DateTimeText value={value} zone={zone} /> : "—";
  const syncedAt = time(record.syncedAt);
  const created = time(record.created);
  const updated = time(record.updated);

  return (
    <Stack spacing={1}>
      <MetadataList
        direction="vertical"
        layout="responsive"
        items={[
          { label: "ID", value: record.id, variant: "mono" },
          { label: "Source ID", value: record.sourceId, variant: "mono" },
          { label: "Checksum", value: record.checksum, variant: "mono" },
          {
            label: "Connector entity ID",
            value: record.connectorEntityId,
            variant: "mono",
          },
          { label: "Origin", value: record.origin, variant: "chip" },
          {
            // #641: provenance only; the record is still its creator's.
            label: "Provenance",
            value: <SessionGeneratedChipUI />,
            variant: "chip",
            hidden: !isSessionGenerated(record),
          },
          {
            label: "Valid",
            value: (
              <Chip
                label={record.isValid ? "Valid" : "Invalid"}
                color={record.isValid ? "success" : "error"}
                size="small"
                variant="outlined"
              />
            ),
            variant: "chip",
          },
          { label: "Synced at", value: syncedAt },
          { label: "Created", value: created },
          { label: "Updated", value: updated },
        ]}
      />

      {record.validationErrors && record.validationErrors.length > 0 && (
        <Alert severity="error">
          <Typography variant="body2" sx={{ fontWeight: "bold", mb: 0.5 }}>
            Validation Errors
          </Typography>
          {record.validationErrors.map((err, i) => (
            <Typography key={i} variant="body2">
              {err.field}: {err.error}
            </Typography>
          ))}
        </Alert>
      )}
    </Stack>
  );
};
