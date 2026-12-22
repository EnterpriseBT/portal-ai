import React, { useState } from "react";

import Chip from "@mui/material/Chip";

import type { OrgUnit } from "@portalai/core/models";
import { BUILTIN_UNITS } from "@portalai/core/registries";
import {
  DataTable,
  GatedButton,
  GatedIconButton,
  IconName,
  NumberText,
  PageSection,
  Stack,
  Typography,
  type ActionGate,
  type DataTableColumn,
} from "@portalai/core/ui";

import { DataResult } from "./DataResult.component";
import { DeleteUnitDialog } from "./DeleteUnitDialog.component";
import { UnitDialog } from "./UnitDialog.component";
import { sdk } from "../api/sdk";
import { decideActionGate } from "../utils/action-gate.util";
import { useCapabilities } from "../utils/use-capabilities.util";

export interface UnitsTabUIProps {
  /** The organization's own units. */
  units: OrgUnit[];
  /** Adding, renaming and deleting here need `org.write`. */
  editGate: ActionGate;
  onAdd: () => void;
  onEdit: (unit: OrgUnit) => void;
  onDelete: (unit: OrgUnit) => void;
}

/**
 * Settings → Units (#1349): the named units number columns can carry, the
 * built-ins every organization has and the organization's own. Everyone can
 * see them; changing them here needs `org.write`. Currencies aren't listed:
 * every ISO 4217 currency is always available.
 */
export const UnitsTabUI: React.FC<UnitsTabUIProps> = ({
  units,
  editGate,
  onAdd,
  onEdit,
  onDelete,
}) => {
  const byId = new Map(units.map((u) => [u.id, u]));

  const columns: DataTableColumn[] = [
    {
      key: "label",
      label: "Name",
      render: (value, row) => (
        <Stack direction="row" spacing={1} alignItems="center">
          <span>{String(value)}</span>
          {!byId.has(String(row.id)) && (
            <Chip label="Built-in" size="small" variant="outlined" />
          )}
        </Stack>
      ),
    },
    {
      key: "key",
      label: "Key",
      render: (value) => (
        <Typography component="code" variant="monospace">
          {String(value)}
        </Typography>
      ),
    },
    {
      key: "suffix",
      label: "Shown as",
      render: (value, row) => (
        <NumberText
          value="1200"
          display={{
            scale: 0,
            unit: {
              currency: null,
              named: {
                key: String(row.key),
                label: String(row.label),
                suffix: String(value),
              },
              label: String(value),
            },
          }}
        />
      ),
    },
    {
      key: "actions",
      label: "",
      headerLabel: "Actions",
      render: (_value, row) => {
        const unit = byId.get(String(row.id));
        if (!unit) return null;
        return (
          <Stack direction="row" spacing={0.5}>
            <GatedIconButton
              size="small"
              aria-label={`Edit ${unit.label}`}
              gate={editGate}
              onClick={() => onEdit(unit)}
              icon={IconName.Edit}
            />
            <GatedIconButton
              size="small"
              color="error"
              aria-label={`Delete ${unit.label}`}
              gate={editGate}
              onClick={() => onDelete(unit)}
              icon={IconName.Delete}
            />
          </Stack>
        );
      },
    },
  ];

  const rows = [
    ...BUILTIN_UNITS.map((u) => ({
      id: `builtin:${u.key}`,
      label: u.label,
      key: u.key,
      suffix: u.suffix,
    })),
    ...units.map((u) => ({
      id: u.id,
      label: u.label,
      key: u.key,
      suffix: u.suffix,
    })),
  ];

  return (
    <PageSection
      title="Units"
      primaryAction={
        <GatedButton
          type="button"
          variant="contained"
          gate={editGate}
          onClick={onAdd}
        >
          Add unit
        </GatedButton>
      }
    >
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {units.length === 0
            ? "You haven't added any units. The built-in units below and every currency are always available to number columns."
            : "Number columns can carry any unit below, or any currency. A unit labels values; it never converts them."}
        </Typography>
        <DataTable label="Units" columns={columns} rows={rows} />
      </Stack>
    </PageSection>
  );
};

/** Settings → Units (#1349): the units, with their add, rename and delete
 *  dialogs. Changes need `org.write`. */
export const UnitsTab: React.FC = () => {
  const { can } = useCapabilities();
  const editGate = decideActionGate({ allowed: can("org.write") });
  const listQuery = sdk.units.list({ limit: 200 });
  const [editor, setEditor] = useState<{
    open: boolean;
    editing: OrgUnit | null;
  }>({ open: false, editing: null });
  const [deleting, setDeleting] = useState<OrgUnit | null>(null);

  return (
    <DataResult results={{ list: listQuery }} loadingMessage="Loading units…">
      {({ list }) => (
        <>
          <UnitsTabUI
            units={list.units}
            editGate={editGate}
            onAdd={() => setEditor({ open: true, editing: null })}
            onEdit={(unit) => setEditor({ open: true, editing: unit })}
            onDelete={setDeleting}
          />
          <UnitDialog
            open={editor.open}
            editing={editor.editing}
            onClose={() => setEditor({ open: false, editing: null })}
          />
          <DeleteUnitDialog
            open={deleting !== null}
            unit={deleting}
            onClose={() => setDeleting(null)}
          />
        </>
      )}
    </DataResult>
  );
};
