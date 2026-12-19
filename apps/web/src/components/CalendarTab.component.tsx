import React, { useState } from "react";

import Chip from "@mui/material/Chip";

import type {
  BuiltinPeriodSetSummary,
  PeriodSetSummary,
} from "@portalai/core/contracts";
import {
  DataTable,
  GatedButton,
  GatedIconButton,
  IconName,
  PageSection,
  Stack,
  Typography,
  type ActionGate,
  type DataTableColumn,
} from "@portalai/core/ui";

import type { PeriodSetDefinition } from "@portalai/core/models";
import { BUILTIN_PERIOD_SETS } from "@portalai/core/utils";

import { DataResult } from "./DataResult.component";
import { DeletePeriodSetDialog } from "./DeletePeriodSetDialog.component";
import { FiscalYearMarkerUI } from "./FiscalYearMarker.component";
import { PeriodSetEditorDialog } from "./PeriodSetEditorDialog.component";
import {
  PeriodSetPeriodsDialog,
  type PeriodsTarget,
} from "./PeriodSetPeriodsDialog.component";
import { sdk } from "../api/sdk";
import { periodSetSaveKeys } from "../api/period-sets.api";
import { decideActionGate } from "../utils/action-gate.util";
import { toServerError } from "../utils/api.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import type { ServerError } from "../utils/api.util";
import {
  BUILTIN_DESCRIPTIONS,
  builtinPeriodSpan,
  describePeriodSet,
  fiscalYearChoices,
  fiscalYearContext,
  orgToday,
  formatPeriodSpan,
} from "../utils/period-set-display.util";

/** A row's set, as View periods needs it: built-ins have no id. */
export interface PeriodSetRef {
  id: string | null;
  key: string;
  name: string;
}

export interface CalendarTabUIProps {
  /** The calendar sets every organization has. */
  builtins: BuiltinPeriodSetSummary[];
  /** The organization's own sets. */
  periodSets: PeriodSetSummary[];
  /** The marked set's key, or `calendar_year`. */
  fiscalYearKey: string;
  /** Adding, editing, deleting and marking need `org.write`. */
  editGate: ActionGate;
  /** A fiscal-year change: the set awaiting confirmation (or null), whether
   *  it's saving, and why it was refused. */
  fiscalYearChange: {
    proposedKey: string | null;
    pending: boolean;
    serverError?: ServerError | null;
  };
  /** Ask to make a set the fiscal year; null cancels the ask. */
  onProposeFiscalYear: (key: string | null) => void;
  onMarkFiscalYear: (key: string) => void;
  onAdd: () => void;
  onEdit: (set: PeriodSetSummary) => void;
  onDelete: (set: PeriodSetSummary) => void;
  /** Anyone who can see the tab can view a set's periods. */
  onViewPeriods: (set: PeriodSetRef) => void;
}

const VIEW_GATE: ActionGate = { kind: "allow" };

/**
 * Settings → Calendar (#1350): the organization's fiscal year and its
 * period sets, such as quarters, a 4-4-5 retail calendar, sprints or a goal
 * window. Everyone can see them; changing them needs `org.write`.
 */
export const CalendarTabUI: React.FC<CalendarTabUIProps> = ({
  builtins,
  periodSets,
  fiscalYearKey,
  editGate,
  fiscalYearChange,
  onProposeFiscalYear,
  onMarkFiscalYear,
  onAdd,
  onEdit,
  onDelete,
  onViewPeriods,
}) => {
  const { choices, followerCount } = fiscalYearChoices(
    periodSets,
    fiscalYearKey
  );
  const byKey = new Map(periodSets.map((s) => [s.key, s]));

  const columns: DataTableColumn[] = [
    {
      key: "name",
      label: "Name",
      render: (value, row) => {
        const set = byKey.get(String(row.key));
        return (
          <Stack direction="row" spacing={1} alignItems="center">
            <span>{String(value)}</span>
            {!set && <Chip label="Built-in" size="small" variant="outlined" />}
            {String(row.key) === fiscalYearKey && (
              <Chip
                label="Fiscal year"
                size="small"
                color="primary"
                variant="outlined"
              />
            )}
          </Stack>
        );
      },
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
    { key: "description", label: "Periods" },
    { key: "span", label: "Span" },
    {
      key: "actions",
      label: "",
      headerLabel: "Actions",
      render: (_value, row) => {
        const set = byKey.get(String(row.key));
        const name = String(row.name);
        return (
          <Stack direction="row" spacing={0.5}>
            <GatedIconButton
              size="small"
              aria-label={`View periods of ${name}`}
              gate={VIEW_GATE}
              onClick={() =>
                onViewPeriods({
                  id: set?.id ?? null,
                  key: String(row.key),
                  name,
                })
              }
              icon={IconName.CalendarMonth}
            />
            {set && (
              <>
                <GatedIconButton
                  size="small"
                  aria-label={`Edit ${name}`}
                  gate={editGate}
                  onClick={() => onEdit(set)}
                  icon={IconName.Edit}
                />
                <GatedIconButton
                  size="small"
                  color="error"
                  aria-label={`Delete ${name}`}
                  gate={editGate}
                  onClick={() => onDelete(set)}
                  icon={IconName.Delete}
                />
              </>
            )}
          </Stack>
        );
      },
    },
  ];

  const rows = [
    ...builtins.map((b) => ({
      id: b.key,
      name: b.name,
      key: b.key,
      description: BUILTIN_DESCRIPTIONS[b.key] ?? "",
      span: formatPeriodSpan(builtinPeriodSpan(b.key)),
    })),
    ...periodSets.map((s) => ({
      id: s.id,
      name: s.name,
      key: s.key,
      description: describePeriodSet(s.definition),
      span: formatPeriodSpan(s),
    })),
  ];

  return (
    <Stack spacing={3}>
      <PageSection title="Fiscal year">
        <FiscalYearMarkerUI
          value={fiscalYearKey}
          options={choices}
          followerCount={followerCount}
          gate={editGate}
          proposedKey={fiscalYearChange.proposedKey}
          pending={fiscalYearChange.pending}
          serverError={fiscalYearChange.serverError}
          onPropose={onProposeFiscalYear}
          onConfirm={onMarkFiscalYear}
        />
      </PageSection>
      <PageSection
        title="Period sets"
        primaryAction={
          <GatedButton
            type="button"
            variant="contained"
            gate={editGate}
            onClick={onAdd}
          >
            Add period set
          </GatedButton>
        }
      >
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            {periodSets.length === 0
              ? "You haven't added any period sets. The calendar year, quarters and months are always available, and the assistant resolves dates against them."
              : "The assistant and queries resolve dates against every set below. Sets may overlap, so one date can be in a quarter, a sprint and a goal window at once."}
          </Typography>
          <DataTable label="Period sets" columns={columns} rows={rows} />
        </Stack>
      </PageSection>
    </Stack>
  );
};

/**
 * Settings → Calendar (#1350), wired: the calendar's read, the fiscal-year
 * change (confirmed first), and the editor, delete and periods dialogs.
 * Changing anything needs `org.write`; viewing needs nothing.
 */
export const CalendarTab: React.FC = () => {
  const { can } = useCapabilities();
  const editGate = decideActionGate({ allowed: can("org.write") });
  const listQuery = sdk.periodSets.list();
  const organization = sdk.organizations.current();
  const mark = sdk.periodSets.update();

  const [editor, setEditor] = useState<{
    open: boolean;
    editing: PeriodSetSummary | null;
  }>({ open: false, editing: null });
  const [deleting, setDeleting] = useState<PeriodSetSummary | null>(null);
  const [viewing, setViewing] = useState<PeriodSetRef | null>(null);
  const [proposedKey, setProposedKey] = useState<string | null>(null);
  const today = orgToday(organization.data?.organization.timezone ?? "UTC");

  const propose = (key: string | null) => {
    mark.reset();
    setProposedKey(key);
  };

  return (
    <DataResult
      results={{ list: listQuery }}
      loadingMessage="Loading the calendar…"
    >
      {({ list }) => {
        const handleMark = (key: string) => {
          // The calendar year is no set: choosing it unmarks the marked one.
          const target =
            key === "calendar_year"
              ? list.periodSets.find((s) => s.isFiscalYear)
              : list.periodSets.find((s) => s.key === key);
          if (!target) return propose(null);
          mark
            .mutateAsync(
              {
                id: target.id,
                body: { isFiscalYear: key !== "calendar_year" },
              },
              {
                invalidate: periodSetSaveKeys(),
                toast: { success: "Fiscal year changed" },
              }
            )
            .then(
              () => propose(null),
              () => undefined
            );
        };

        const periodsTarget = ((): PeriodsTarget | null => {
          if (!viewing) return null;
          if (viewing.id) {
            const set = list.periodSets.find((s) => s.id === viewing.id);
            return set
              ? {
                  id: set.id,
                  key: set.key,
                  name: set.name,
                  description: describePeriodSet(set.definition),
                  definition: set.definition,
                  span: set,
                }
              : null;
          }
          const builtin = (
            BUILTIN_PERIOD_SETS as Record<
              string,
              { definition: PeriodSetDefinition }
            >
          )[viewing.key];
          return builtin
            ? {
                id: null,
                key: viewing.key,
                name: viewing.name,
                description: BUILTIN_DESCRIPTIONS[viewing.key] ?? "",
                definition: builtin.definition,
                span: builtinPeriodSpan(viewing.key),
              }
            : null;
        })();

        return (
          <>
            <CalendarTabUI
              builtins={list.builtins}
              periodSets={list.periodSets}
              fiscalYearKey={list.fiscalYearKey}
              editGate={editGate}
              fiscalYearChange={{
                proposedKey,
                pending: mark.isPending,
                serverError: toServerError(mark.error),
              }}
              onProposeFiscalYear={propose}
              onMarkFiscalYear={handleMark}
              onAdd={() => setEditor({ open: true, editing: null })}
              onEdit={(set) => setEditor({ open: true, editing: set })}
              onDelete={setDeleting}
              onViewPeriods={setViewing}
            />
            <PeriodSetEditorDialog
              open={editor.open}
              editing={editor.editing}
              fiscalYear={fiscalYearContext(list.periodSets)}
              previewDate={today}
              onClose={() => setEditor({ open: false, editing: null })}
            />
            <DeletePeriodSetDialog
              open={deleting !== null}
              set={deleting}
              onClose={() => setDeleting(null)}
            />
            <PeriodSetPeriodsDialog
              open={viewing !== null}
              target={periodsTarget}
              today={today}
              onClose={() => setViewing(null)}
            />
          </>
        );
      }}
    </DataResult>
  );
};
