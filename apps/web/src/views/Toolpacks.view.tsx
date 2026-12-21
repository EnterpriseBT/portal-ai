import React, { useEffect, useMemo, useState } from "react";

import type { ToolpackWithCapabilities as Toolpack } from "@portalai/core/contracts";
import {
  ALLOW,
  Box,
  DataTable,
  GatedButton,
  Icon,
  IconName,
  PageHeader,
  Stack,
  type ActionGate,
  type DataTableColumn,
} from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import AddIcon from "@mui/icons-material/Add";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import RefreshIcon from "@mui/icons-material/Refresh";
import { useNavigate } from "@tanstack/react-router";

import DataResult from "../components/DataResult.component";
import {
  PaginationToolbar,
  usePagination,
} from "../components/PaginationToolbar.component";
import { ToolpackMetadataModalUI } from "../components/ToolpackMetadataModal.component";
import { RegisterToolpackDialogUI } from "../components/RegisterToolpackDialog.component";
import { EditToolpackDialogUI } from "../components/EditToolpackDialog.component";
import { DeleteToolpackDialogUI } from "../components/DeleteToolpackDialog.component";
import { SigningSecretRevealDialogUI } from "../components/SigningSecretRevealDialog.component";
import { sdk, queryKeys } from "../api/sdk";
import { toServerError } from "../utils/api.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { timeColumn } from "../utils/time-column.util";
import {
  ALL_BUILTIN_SLUGS,
  isBuiltinPackEntitled,
  UNENTITLED_PACK_BADGE,
} from "../utils/tool-packs.util";
import { useBuiltinEntitlements } from "../utils/use-builtin-entitlements.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { useActionGate } from "../utils/use-action-gate.util";
import { serverErrorMessage } from "../utils/permission-denied.util";

// ── Helpers ─────────────────────────────────────────────────────────

/** A custom pack's last schema fetch; a built-in pack has none. */
function lastRefreshedAt(toolpack: Toolpack): number | null {
  return toolpack.kind === "custom" ? toolpack.schemaFetchedAt : null;
}

interface ToolpackRow {
  id: string;
  name: string;
  kind: "builtin" | "custom";
  /** Needed by the kind column to resolve a built-in row's entitlement (#284). */
  slug: string;
  description: string;
  toolCount: number;
  lastRefreshed: number | null;
}

// ── Pure UI ─────────────────────────────────────────────────────────

export interface ToolpacksUIProps {
  toolpacks: Toolpack[];
  /** The zone refresh times are in (#1407). */
  zone: DisplayZone;
  selected: Toolpack | null;
  onSelect: (toolpack: Toolpack) => void;
  onCloseModal: () => void;
  /** Optional — when set, the page renders a "Register toolpack" button. */
  onRegister?: () => void;
  /** #691: how Register renders — decided by the container from class
   *  toolpack write and the plan's `customToolpacks` (an upsell when the plan
   *  excludes it). Defaults to allow. */
  registerGate?: ActionGate;
  /** Optional — fires when the Edit action on a custom row is clicked. */
  onEdit?: (toolpack: Toolpack) => void;
  /** Optional — fires when the Delete action on a custom row is clicked. */
  onDelete?: (toolpack: Toolpack) => void;
  /** Optional — fires when the Refresh action on a custom row is clicked. */
  onRefresh?: (toolpack: Toolpack) => void;
  /**
   * Id of the toolpack whose refresh is currently in flight, if any.
   * The row-level refresh button disables itself and renders a
   * spinner in place of the refresh icon while this matches its id.
   */
  refreshingId?: string | null;
  /**
   * Whether the org's tier includes custom toolpacks (#214). When false,
   * custom rows badge "Inactive on your plan" and Register disables with
   * a tooltip — honesty affordances; the server 403 is the gate.
   * Defaults to true so existing callers are unchanged.
   */
  customToolpacksEntitled?: boolean;
  /**
   * Built-in pack slugs the org's tier includes (#284) — the built-in
   * counterpart to `customToolpacksEntitled`. Rows whose slug falls outside
   * the set carry the same "Inactive on your plan" badge, and their metadata
   * modal states the limit. Defaults to every built-in (fail open).
   */
  entitledBuiltinSlugs?: ReadonlySet<string>;
}

export const NOT_ENTITLED_TOOLTIP =
  "Your plan does not include custom toolpacks";

export const ToolpacksUI: React.FC<ToolpacksUIProps> = ({
  toolpacks,
  zone,
  selected,
  onSelect,
  onCloseModal,
  onRegister,
  registerGate = ALLOW,
  onEdit,
  onDelete,
  onRefresh,
  refreshingId,
  customToolpacksEntitled = true,
  entitledBuiltinSlugs = ALL_BUILTIN_SLUGS,
}) => {
  const navigate = useNavigate();

  const pagination = usePagination({
    sortFields: [
      { field: "name", label: "Name" },
      { field: "kind", label: "Kind" },
      { field: "toolCount", label: "# Tools" },
    ],
    defaultSortBy: "name",
    defaultSortOrder: "asc",
    limit: 20,
  });

  const filtered = useMemo(() => {
    const q = pagination.search.trim().toLowerCase();
    if (!q) return toolpacks;
    return toolpacks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.description ?? "").toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q)
    );
  }, [toolpacks, pagination.search]);

  const showActions = Boolean(onEdit || onDelete || onRefresh);

  const columns: DataTableColumn[] = useMemo(() => {
    const base: DataTableColumn[] = [
      {
        key: "name",
        label: "Name",
        sortable: true,
        // #794: opening a pack's details is an action, so the name is a
        // button a keyboard reaches; the row click stays for pointers.
        render: (value, row) => (
          <Link
            component="button"
            type="button"
            onClick={() => {
              const tp = toolpacks.find((t) => t.id === row.id);
              if (tp) onSelect(tp);
            }}
          >
            {String(value)}
          </Link>
        ),
      },
      {
        key: "kind",
        label: "Kind",
        sortable: true,
        render: (value, row) => {
          // Two axes, one badge: custom packs read #214's boolean, built-ins
          // read #284's allowlist. A row is inactive on either count.
          const inactive =
            value === "custom"
              ? !customToolpacksEntitled
              : !isBuiltinPackEntitled(
                  String((row as unknown as ToolpackRow).slug),
                  entitledBuiltinSlugs
                );
          return (
            <Stack direction="row" spacing={0.5}>
              <Chip
                size="small"
                variant="outlined"
                label={value === "builtin" ? "Built-in" : "Custom"}
              />
              {inactive && (
                <Chip
                  size="small"
                  color="warning"
                  variant="outlined"
                  label={UNENTITLED_PACK_BADGE}
                />
              )}
            </Stack>
          );
        },
      },
      {
        key: "description",
        label: "Description",
        render: (value) => {
          const text = String(value ?? "");
          return text.length > 90 ? `${text.slice(0, 90)}…` : text;
        },
      },
      {
        key: "toolCount",
        label: "# Tools",
        sortable: true,
      },
      timeColumn("lastRefreshed", "Last refreshed", zone, { empty: "—" }),
    ];

    if (!showActions) return base;

    base.push({
      key: "actions",
      label: "Actions",
      render: (_value, row) => {
        const tp = toolpacks.find((t) => t.id === row.id);
        if (!tp || tp.kind !== "custom") return null;
        // #794: each action names its pack, so a list of "Edit" buttons
        // says which is which.
        // #691: a pack's actions follow its own capabilities (a custom pack
        // is its creator's; owner/admin write any). Refresh and Edit rewrite
        // the pack, so both need write.
        const canWrite = tp.capabilities.write;
        const canDelete = tp.capabilities.delete;
        if (!canWrite && !canDelete) return null;
        return (
          <Stack direction="row" spacing={0.5}>
            {onRefresh && canWrite && (
              <IconButton
                size="small"
                aria-label={`Refresh ${tp.name} schema`}
                disabled={refreshingId === tp.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onRefresh(tp);
                }}
              >
                {refreshingId === tp.id ? (
                  <CircularProgress
                    size={16}
                    data-testid={`toolpack-refresh-spinner-${tp.id}`}
                  />
                ) : (
                  <RefreshIcon fontSize="small" />
                )}
              </IconButton>
            )}
            {onEdit && canWrite && (
              <IconButton
                size="small"
                aria-label={`Edit ${tp.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(tp);
                }}
              >
                <EditIcon fontSize="small" />
              </IconButton>
            )}
            {onDelete && canDelete && (
              <IconButton
                size="small"
                color="error"
                aria-label={`Delete ${tp.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(tp);
                }}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
            )}
          </Stack>
        );
      },
    });
    return base;
  }, [
    toolpacks,
    onSelect,
    onEdit,
    onDelete,
    onRefresh,
    refreshingId,
    showActions,
    customToolpacksEntitled,
    entitledBuiltinSlugs,
    zone,
  ]);

  const rows: ToolpackRow[] = useMemo(
    () =>
      filtered.map(
        (t): ToolpackRow => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          slug: t.slug,
          description: t.description ?? "",
          toolCount: t.tools.length,
          lastRefreshed: lastRefreshedAt(t),
        })
      ),
    [filtered]
  );

  const sortedRows = useMemo(() => {
    if (!pagination.sortBy) return rows;
    const dir = pagination.sortOrder === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = a[pagination.sortBy as keyof ToolpackRow];
      const vb = b[pagination.sortBy as keyof ToolpackRow];
      if (va === vb) return 0;
      if (va == null) return -dir;
      if (vb == null) return dir;
      return va < vb ? -dir : dir;
    });
  }, [rows, pagination.sortBy, pagination.sortOrder]);

  // Client-side pagination — the toolpacks list is small but the
  // toolbar still drives offset/limit for consistency with other views.
  const pagedRows = useMemo(
    () =>
      sortedRows.slice(pagination.offset, pagination.offset + pagination.limit),
    [sortedRows, pagination.offset, pagination.limit]
  );

  // Keep the toolbar's "X of Y" count in sync with the filtered set.
  useEffect(() => {
    pagination.setTotal(sortedRows.length);
  }, [sortedRows.length, pagination]);

  return (
    <Box>
      <Stack spacing={4}>
        <PageHeader
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Toolpacks" },
          ]}
          onNavigate={(href) => navigate({ to: href })}
          title="Toolpacks"
          icon={<Icon name={IconName.Extension} />}
          primaryAction={
            onRegister && registerGate.kind !== "hide" ? (
              <GatedButton
                variant="contained"
                startIcon={<AddIcon />}
                onClick={onRegister}
                gate={registerGate}
              >
                Register toolpack
              </GatedButton>
            ) : undefined
          }
        />

        <PaginationToolbar {...pagination.toolbarProps} />

        <DataTable
          label="Toolpacks"
          columns={columns}
          rows={pagedRows as unknown as Record<string, unknown>[]}
          sortColumn={pagination.sortBy}
          sortDirection={pagination.sortOrder}
          onSort={pagination.setSortBy}
          onRowClick={(row) => {
            const tp = toolpacks.find((t) => t.id === row.id);
            if (tp) onSelect(tp);
          }}
          emptyMessage="No toolpacks match your filter"
        />
      </Stack>

      <ToolpackMetadataModalUI
        zone={zone}
        toolpack={selected}
        open={selected !== null}
        onClose={onCloseModal}
        entitled={
          selected === null ||
          (selected.kind === "custom"
            ? customToolpacksEntitled
            : isBuiltinPackEntitled(selected.slug, entitledBuiltinSlugs))
        }
      />
    </Box>
  );
};

// ── Container ───────────────────────────────────────────────────────

// #985: passed as each call's `invalidate`, which still runs if the page
// unmounts before the request settles.
const TOOLPACK_KEYS = [queryKeys.toolpacks.root];

export const Toolpacks: React.FC = () => {
  const zone = useViewerTimeZone();
  const [selected, setSelected] = useState<Toolpack | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [editing, setEditing] = useState<Toolpack | null>(null);
  const [deleting, setDeleting] = useState<Toolpack | null>(null);

  const listResult = sdk.toolpacks.list();
  // #214: entitlement affordances derive from the tier policy the usage
  // endpoint already ships — no new endpoint. Optimistic-true while
  // loading (the server 403 is the real gate; a brief enabled state never
  // grants anything).
  const usageResult = sdk.organizations.usage();
  const customToolpacksEntitled =
    usageResult.data?.tier.entitlements.customToolpacks ?? true;
  // #691: Register is an action, so its entitlement fails closed (unlike the
  // display badge above): allowed with class toolpack write, an upsell to
  // Billing when the plan excludes custom toolpacks.
  const { canOnResource } = useCapabilities();
  const { gate, entitled } = useActionGate();
  const registerGate = gate({
    // #708: the create route's own check (owner/admin by default).
    allowed: canOnResource("toolpack", "create"),
    entitled: entitled("customToolpacks"),
    upgradeReason: NOT_ENTITLED_TOOLTIP,
  });
  // #284: same query, other axis.
  const { entitledSlugs: entitledBuiltinSlugs } = useBuiltinEntitlements();
  const registerMutation = sdk.toolpacks.register();
  const updateMutation = sdk.toolpacks.update(editing?.id ?? "");
  const refreshMutation = sdk.toolpacks.refresh();
  const deleteMutation = sdk.toolpacks.remove(deleting?.id ?? "");
  const rotateSecretMutation = sdk.toolpacks.rotateSigningSecret(
    editing?.id ?? ""
  );

  // Phase 6: signing secret revealed once after registration or
  // rotation. The reveal dialog lifts state up so both flows share
  // the same UI; null hides the dialog.
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  // #911: remounting the register dialog after a success gives the next
  // registration a fresh signing secret; a cancelled attempt keeps its own.
  const [registerDialogKey, setRegisterDialogKey] = useState(0);

  return (
    <>
      <DataResult pageTitle="Toolpacks" results={{ list: listResult }}>
        {({ list }) => (
          <ToolpacksUI
            zone={zone}
            toolpacks={list.toolpacks as Toolpack[]}
            selected={selected}
            onSelect={setSelected}
            onCloseModal={() => setSelected(null)}
            onRegister={() => setRegisterOpen(true)}
            registerGate={registerGate}
            customToolpacksEntitled={customToolpacksEntitled}
            entitledBuiltinSlugs={entitledBuiltinSlugs}
            onEdit={(t) => setEditing(t)}
            onDelete={(t) => setDeleting(t)}
            refreshingId={
              refreshMutation.isPending
                ? (refreshMutation.variables?.id ?? null)
                : null
            }
            onRefresh={(t) => {
              refreshMutation.mutate(
                { id: t.id },
                {
                  invalidate: TOOLPACK_KEYS,
                  toast: {
                    success: `Refreshed "${t.name}".`,
                    error: (err) =>
                      `Failed to refresh "${t.name}": ${serverErrorMessage(err)}`,
                  },
                }
              );
            }}
          />
        )}
      </DataResult>

      <RegisterToolpackDialogUI
        key={registerDialogKey}
        open={registerOpen}
        onClose={() => {
          setRegisterOpen(false);
          registerMutation.reset();
        }}
        onSubmit={(body) => {
          registerMutation.mutate(body, {
            invalidate: TOOLPACK_KEYS,
            onSuccess: (data) => {
              setRegisterOpen(false);
              setRegisterDialogKey((k) => k + 1);
              if (data.signingSecret) {
                setRevealedSecret(data.signingSecret);
              }
            },
          });
        }}
        isPending={registerMutation.isPending}
        serverError={toServerError(registerMutation.error)}
      />

      <EditToolpackDialogUI
        open={editing !== null}
        toolpack={editing}
        onClose={() => {
          setEditing(null);
          updateMutation.reset();
          refreshMutation.reset();
          rotateSecretMutation.reset();
        }}
        onSubmit={(body) => {
          updateMutation.mutate(body, {
            invalidate: TOOLPACK_KEYS,
            onSuccess: () => setEditing(null),
          });
        }}
        onRefresh={() => {
          if (!editing) return;
          const target = editing;
          refreshMutation.mutate(
            { id: target.id },
            {
              invalidate: TOOLPACK_KEYS,
              toast: {
                success: `Refreshed "${target.name}".`,
                error: (err) =>
                  `Failed to refresh "${target.name}": ${serverErrorMessage(err)}`,
              },
            }
          );
        }}
        onRotateSecret={() => {
          rotateSecretMutation.mutate(undefined, {
            invalidate: TOOLPACK_KEYS,
            onSuccess: (data) => {
              setEditing(null);
              setRevealedSecret(data.signingSecret);
            },
          });
        }}
        isPending={updateMutation.isPending}
        isRefreshing={refreshMutation.isPending}
        isRotatingSecret={rotateSecretMutation.isPending}
        serverError={toServerError(updateMutation.error)}
        refreshError={toServerError(refreshMutation.error)}
      />

      <SigningSecretRevealDialogUI
        open={revealedSecret !== null}
        signingSecret={revealedSecret}
        onClose={() => setRevealedSecret(null)}
      />

      <DeleteToolpackDialogUI
        open={deleting !== null}
        toolpackName={deleting?.name ?? ""}
        onClose={() => {
          setDeleting(null);
          deleteMutation.reset();
        }}
        onConfirm={() => {
          deleteMutation.mutate(undefined, {
            invalidate: [...TOOLPACK_KEYS, queryKeys.stations.root],
            onSuccess: () => setDeleting(null),
          });
        }}
        isPending={deleteMutation.isPending}
        serverError={toServerError(deleteMutation.error)}
      />
    </>
  );
};
