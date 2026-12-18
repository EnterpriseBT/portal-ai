import React, { useCallback, useRef, useState } from "react";

import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Chip from "@mui/material/Chip";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Divider from "@mui/material/Divider";

import {
  AsyncSearchableSelect,
  GatedButton,
  GatedIconButton,
  IconName,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { ActionGate, SelectOption } from "@portalai/core/ui";
import type {
  GrantView,
  GrantAccess,
  ShareGrantee,
  ShareGranteeOption,
} from "@portalai/core/contracts";

import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { useToast } from "../utils/toast.context";
import { FormAlert } from "./FormAlert.component";
import { toServerError, type ServerError } from "../utils/api.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { exposureLine } from "../utils/pin-exposure.util";

/** The picker's value for a grantee: `team`, or `<kind>:<id>`. */
const granteeValue = (g: ShareGrantee): string => {
  switch (g.type) {
    case "team":
      return "team";
    case "user":
      return `user:${g.userId}`;
    case "group":
      return `group:${g.groupId}`;
    case "role":
      return `role:${g.roleId}`;
  }
};

/** What kind of grantee an option or share is, said beside its name. */
const KIND_LABEL: Record<ShareGrantee["type"], string> = {
  team: "Everyone",
  user: "Member",
  group: "Group",
  role: "Role",
};

const TEAM: ShareGrantee = { type: "team" };
/** The team's share is the base member role's (`sysrole:<org>:member`); its
 *  row says "The team" and carries no Role caption. */
const isTeamShare = (g: GrantView) =>
  g.principalType === "role" && /^sysrole:[^:]+:member$/.test(g.principalId);
const TEAM_OPTION: SelectOption = {
  value: "team",
  label: "The team",
  description: KIND_LABEL.team,
};
const SEARCH_FAILED = "Couldn't search people, groups and roles. Try again.";
const NO_GRANTEE: ActionGate = {
  kind: "disable",
  reason: "Choose who to share with",
};

// ── UI (pure) ────────────────────────────────────────────────────────────

export interface ShareDialogUIProps {
  open: boolean;
  onClose: () => void;
  /** Human name of the object being shared (dialog title context). */
  resourceLabel: string;
  /**
   * #845: who the caller may share with, matched by name: the team,
   * members, and the groups and roles they can read.
   */
  onSearchGrantees: (q: string) => Promise<ShareGranteeOption[]>;
  /** Current shares (grouped per principal). */
  grants: GrantView[];
  grantsLoading?: boolean;
  /**
   * The station's attached curated views (#599). Only supplied when sharing a
   * **station** — surfaced as a reviewable "also share these views" checklist so
   * sharing a station can convey its data views. Each selection becomes an
   * independent, individually-revocable curated_view share (no auto-composition,
   * so revoking the station share never silently removes a view grant).
   */
  attachedViews?: { id: string; label: string }[];
  onShare: (
    grantee: ShareGrantee,
    access: GrantAccess,
    selectedViewIds: string[]
  ) => void;
  onRevoke: (id: string) => void;
  /** #1248: what sharing a pin exposes ("Everyone you share this pin with
   *  sees its data as Finance analysts sees it: …"). */
  exposure?: string | null;
  isPending?: boolean;
  serverError: ServerError | null;
}

export const ShareDialogUI: React.FC<ShareDialogUIProps> = ({
  open,
  onClose,
  resourceLabel,
  onSearchGrantees,
  grants,
  grantsLoading = false,
  attachedViews,
  onShare,
  onRevoke,
  exposure = null,
  isPending = false,
  serverError,
}) => {
  const [chosen, setChosen] = useState<ShareGrantee | null>(TEAM);
  const [searchFailed, setSearchFailed] = useState(false);
  // The grantee behind each value the search has offered.
  const granteesByValue = useRef(
    new Map<string, ShareGrantee>([["team", TEAM]])
  );
  const [access, setAccess] = useState<GrantAccess>("read");
  // #599: which attached views to also share (station only). Preselect all —
  // "share the station's data" — but every one stays reviewable/deselectable.
  const [selectedViewIds, setSelectedViewIds] = useState<Set<string>>(
    new Set()
  );
  const granteeRef = useDialogAutoFocus(open);

  // Reset only when the dialog opens. A refetch while it's open hands it a new
  // attachedViews array; resetting then would swap the chosen grantee for the
  // team behind a chip that still names the old choice (#845 smoke).
  const wasOpen = useRef(false);
  const viewsSeeded = useRef(false);
  React.useEffect(() => {
    if (open && !wasOpen.current) {
      setChosen(TEAM);
      setSearchFailed(false);
      setAccess("read");
      viewsSeeded.current = false;
    }
    wasOpen.current = open;
  }, [open]);
  // Preselect the attached views once per opening, when they first arrive.
  // The container passes [] while its views query loads, so an empty list
  // doesn't count as arrived (a station with none has nothing to preselect).
  React.useEffect(() => {
    if (open && !viewsSeeded.current && attachedViews?.length) {
      viewsSeeded.current = true;
      setSelectedViewIds(new Set(attachedViews.map((v) => v.id)));
    }
  }, [open, attachedViews]);

  const allSelected =
    !!attachedViews &&
    attachedViews.length > 0 &&
    selectedViewIds.size === attachedViews.length;
  const someSelected = selectedViewIds.size > 0 && !allSelected;

  const toggleAll = () =>
    setSelectedViewIds(
      allSelected ? new Set() : new Set((attachedViews ?? []).map((v) => v.id))
    );
  const toggleView = (id: string) =>
    setSelectedViewIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleSearch = useCallback(
    async (q: string): Promise<SelectOption[]> => {
      const options = await onSearchGrantees(q);
      setSearchFailed(false);
      return options.map((o) => {
        const value = granteeValue(o.grantee);
        granteesByValue.current.set(value, o.grantee);
        return {
          value,
          label: o.label,
          description: KIND_LABEL[o.grantee.type],
        };
      });
    },
    [onSearchGrantees]
  );
  const handleSearchError = useCallback(() => setSearchFailed(true), []);
  const loadSelected = useCallback(
    async (value: string) => (value === "team" ? TEAM_OPTION : null),
    []
  );

  // Read in an event handler, never during render.
  const handleGranteeChange = (value: string | null) =>
    setChosen(value ? (granteesByValue.current.get(value) ?? null) : null);
  const handleShare = () => {
    if (!chosen) return;
    onShare(chosen, access, Array.from(selectedViewIds));
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending || !chosen}
      open={open}
      onClose={onClose}
      title={`Share “${resourceLabel}”`}
      maxWidth="sm"
      fullWidth
      onSubmit={handleShare}
      actions={
        <Stack direction="row" spacing={1}>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(isPending, "Wait for this to finish")}
          >
            Done
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={handleShare}
            gate={chosen ? pendingGate(isPending) : NO_GRANTEE}
          >
            {isPending ? "Sharing..." : "Share"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2.5} sx={{ pt: 1 }}>
        {exposure && (
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="share-exposure"
          >
            {exposure}
          </Typography>
        )}
        <Stack direction="row" spacing={1.5}>
          <AsyncSearchableSelect
            inputRef={granteeRef}
            label="Share with"
            placeholder="Search people, groups and roles"
            value={chosen ? granteeValue(chosen) : null}
            onChange={handleGranteeChange}
            onSearch={handleSearch}
            onSearchError={handleSearchError}
            loadSelectedOption={loadSelected}
            error={searchFailed}
            helperText={searchFailed ? SEARCH_FAILED : undefined}
            noOptionsText="No one matches"
            fullWidth
          />
          <TextField
            select
            label="Access"
            value={access}
            onChange={(e) => setAccess(e.target.value as GrantAccess)}
            sx={{ minWidth: 160 }}
            slotProps={{ htmlInput: { "aria-label": "Access" } }}
          >
            <MenuItem value="read">Read</MenuItem>
            <MenuItem value="read-write">Read &amp; write</MenuItem>
          </TextField>
        </Stack>

        {attachedViews && attachedViews.length > 0 && (
          <Stack spacing={0.5}>
            <Divider />
            <FormControlLabel
              control={
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onChange={toggleAll}
                  size="small"
                  inputProps={{ "aria-label": "Select all views" }}
                />
              }
              label={
                <Typography variant="subtitle2">
                  Also share attached views ({selectedViewIds.size}/
                  {attachedViews.length})
                </Typography>
              }
            />
            <Stack sx={{ pl: 3, maxHeight: 180, overflowY: "auto" }}>
              {attachedViews.map((v) => (
                <FormControlLabel
                  key={v.id}
                  control={
                    <Checkbox
                      checked={selectedViewIds.has(v.id)}
                      onChange={() => toggleView(v.id)}
                      size="small"
                      inputProps={{ "aria-label": `Share view ${v.label}` }}
                    />
                  }
                  label={<Typography variant="body2">{v.label}</Typography>}
                />
              ))}
            </Stack>
          </Stack>
        )}

        <FormAlert serverError={serverError} />

        <Stack spacing={1}>
          <Typography variant="subtitle2">Shared with</Typography>
          {grantsLoading ? (
            <Typography variant="body2" color="text.secondary">
              Loading…
            </Typography>
          ) : grants.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Not shared with anyone yet.
            </Typography>
          ) : (
            grants.map((g) => (
              <Stack
                key={g.id}
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                spacing={1}
              >
                <Stack direction="row" alignItems="baseline" spacing={1}>
                  <Typography variant="body2">{g.principalLabel}</Typography>
                  {(g.principalType === "group" ||
                    (g.principalType === "role" && !isTeamShare(g))) && (
                    <Typography variant="caption" color="text.secondary">
                      {KIND_LABEL[g.principalType]}
                    </Typography>
                  )}
                </Stack>
                <Stack direction="row" alignItems="center" spacing={1}>
                  <Chip size="small" label={g.access} />
                  <GatedIconButton
                    icon={IconName.Delete}
                    size="small"
                    color="error"
                    gate={pendingGate(isPending, "Wait for this to finish")}
                    onClick={() => onRevoke(g.id)}
                    aria-label={`Revoke share for ${g.principalLabel}`}
                  />
                </Stack>
              </Stack>
            ))
          )}
        </Stack>
      </Stack>
    </Modal>
  );
};

// ── Container ────────────────────────────────────────────────────────────

export interface ShareDialogProps {
  open: boolean;
  onClose: () => void;
  resourceType: "station" | "pin" | "curated_view";
  resourceId: string;
  resourceLabel: string;
  /** #1248: a data pin's access, named as "as <name> sees it" reads (a
   *  person's or group's name, or "you"). Given, the dialog says what
   *  sharing the pin exposes. */
  pinAccessName?: string;
}

/**
 * Object-sharing dialog (#621) — wires `sdk.grants` + the grantee search (#845) and
 * delegates rendering to {@link ShareDialogUI}. Share failures surface in the
 * dialog's `FormAlert` (it stays open to retry); a success toasts and
 * invalidates the object's grant list + the object's own query (so its `capabilities.share`
 * / visibility refresh).
 */
export const ShareDialog: React.FC<ShareDialogProps> = ({
  open,
  onClose,
  resourceType,
  resourceId,
  resourceLabel,
  pinAccessName,
}) => {
  const { mutateAsync: searchGranteesMutate } = sdk.grants.grantees();
  // #1248: what sharing a data pin exposes, counted as its access.
  const exposureQuery = sdk.portalResults.exposure(resourceId, {
    enabled: open && resourceType === "pin" && pinAccessName !== undefined,
  });
  // Stable (mutateAsync is), so the picker doesn't re-run its search.
  const searchGrantees = useCallback(
    async (q: string) => (await searchGranteesMutate({ q })).options,
    [searchGranteesMutate]
  );
  const grantsQuery = sdk.grants.list(resourceType, resourceId, {
    enabled: open,
  });
  // #599: a station's attached curated views, for the "also share views" list.
  const attachedViewsQuery = sdk.curatedViews.list(
    {
      stationId: resourceId,
      limit: 200,
    } as Parameters<typeof sdk.curatedViews.list>[0],
    { enabled: open && resourceType === "station" }
  );
  const share = sdk.grants.share();
  const revoke = sdk.grants.revoke();
  const toast = useToast();

  const attachedViews =
    resourceType === "station"
      ? (attachedViewsQuery.data?.curatedViews ?? []).map((v) => ({
          id: v.id,
          label: v.label,
        }))
      : undefined;

  // What a share or revoke makes stale. #985: passed as each call's
  // `invalidate`, which still runs if the dialog unmounts mid-request.
  const shareKeys = [
    queryKeys.grants.list(resourceType, resourceId),
    resourceType === "station"
      ? queryKeys.stations.root
      : resourceType === "curated_view"
        ? queryKeys.curatedViews.root
        : queryKeys.portalResults.root,
  ];

  const handleShare = async (
    grantee: ShareGrantee,
    access: GrantAccess,
    selectedViewIds: string[]
  ) => {
    try {
      // Refresh once, from the last write of the sequence (#985).
      const last = selectedViewIds.length - 1;
      await share.mutateAsync(
        { resourceType, resourceId, grantee, access },
        last < 0 ? { invalidate: shareKeys } : undefined
      );
      // #599: each selected attached view becomes its own read share (the
      // backend composes its field grant). Independent + individually revocable.
      for (const [i, viewId] of selectedViewIds.entries()) {
        await share.mutateAsync(
          {
            resourceType: "curated_view",
            resourceId: viewId,
            grantee,
            access: "read",
          },
          i === last
            ? { invalidate: [...shareKeys, queryKeys.curatedViews.root] }
            : undefined
        );
      }
      toast.success(
        selectedViewIds.length > 0
          ? `Shared with ${selectedViewIds.length} view${selectedViewIds.length === 1 ? "" : "s"}`
          : "Shared"
      );
    } catch {
      // Failure surfaces in the dialog's FormAlert (share.error); stays open.
    }
  };

  const handleRevoke = (id: string) => {
    revoke.mutate(
      { id },
      {
        invalidate: shareKeys,
        toast: { success: "Share revoked", error: "Failed to revoke" },
      }
    );
  };

  return (
    <ShareDialogUI
      open={open}
      onClose={() => {
        share.reset();
        onClose();
      }}
      resourceLabel={resourceLabel}
      onSearchGrantees={searchGrantees}
      grants={grantsQuery.data?.grants ?? []}
      grantsLoading={grantsQuery.isLoading}
      attachedViews={attachedViews}
      onShare={handleShare}
      onRevoke={handleRevoke}
      exposure={
        pinAccessName === undefined
          ? null
          : exposureLine(exposureQuery.data, pinAccessName)
      }
      isPending={share.isPending || revoke.isPending}
      serverError={toServerError(share.error)}
    />
  );
};
