import React, { useState } from "react";

import {
  CircularProgress,
  Divider,
  Alert,
  Checkbox,
  FormControlLabel,
} from "@mui/material";

import {
  ALLOW,
  Box,
  BulkActionBar,
  Button,
  GatedButton,
  Icon,
  IconName,
  Stack,
  Typography,
  StatusMessage,
  type ActionGate,
} from "@portalai/core/ui";
import type {
  Member,
  RoleRef,
  SeatUsage,
  InvitationResponse,
  InviteCreateRequest,
  EmailDelivery,
} from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { accessChangeKeys } from "../utils/access-change-invalidation.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { useActionGate } from "../utils/use-action-gate.util";
import { useCustomRbacEntitled } from "../utils/use-custom-rbac-entitled.util";
import { useToast } from "../utils/toast.context";
import { toServerError } from "../utils/api.util";
import { MemberListUI, type GroupOption } from "./MemberList.component";
import { RemoveMemberDialog } from "./RemoveMemberDialog.component";
import { InviteMemberDialog } from "./InviteMemberDialog.component";
import { PendingInvitationListUI } from "./PendingInvitationList.component";
import { InviteLinkFieldUI } from "./InviteLinkField.component";
import { ResendInvitationDialogUI } from "./ResendInvitationDialog.component";
import {
  invitationOutcomeMessage,
  invitationOutcomeSeverity,
} from "../utils/invitation-delivery.util";
import { ConfirmBulkActionDialog } from "./ConfirmBulkActionDialog.component";
import { BulkMemberRoleDialog } from "./BulkMemberRoleDialog.component";
import {
  OVER_CAP_REASON,
  useTableSelection,
} from "../utils/use-table-selection.util";
import { useStartBulkAction } from "../utils/use-start-bulk-action.util";
import type { ServerError } from "../utils/api.util";

/** #1304: a bulk action the members or invitations table starts. */
export interface BulkSeatActionRequest {
  actionId:
    | "member.add_role"
    | "member.remove_role"
    | "member.remove"
    | "invitation.revoke"
    | "invitation.resend";
  ids: string[];
  input: Record<string, unknown>;
}

type SeatDialog =
  | "add_role"
  | "remove_role"
  | "remove"
  | "revoke"
  | "resend"
  | null;

// ── UI (pure) ──────────────────────────────────────────────────────────

/** The latest invite or resend: its one-time link, and what its email did. */
export interface LastInvite {
  url: string;
  email: string;
  delivery: EmailDelivery["status"];
}

export interface MembersTabUIProps {
  members: Member[];
  /** The zone its dates are in (#1407). */
  zone: DisplayZone;
  seatUsage: SeatUsage;
  invitations: InvitationResponse[];
  /** Whether the caller may assign roles (`can("member.role.assign")`). */
  canManageRoles: boolean;
  callerUserId: string;
  /** #622: the roles assignable here (system + custom) — the multiselect's
   *  options, keyed by slug. */
  assignableRoles: RoleRef[];
  onSetRoles: (userId: string, roleSlugs: string[]) => void;
  /** #622: the org's custom groups + whether the member-centric group column
   *  shows (entitled + capable) + its set-the-set handler. */
  groups?: GroupOption[];
  canManageGroups?: boolean;
  onSetGroups?: (userId: string, groupIds: string[]) => void;
  onRemoveClick: (member: Member) => void;
  onInviteClick: () => void;
  onResend: (invitation: InvitationResponse) => void;
  onRevoke: (invitation: InvitationResponse) => void;
  /** #691: how Invite renders. At the seat cap it's an upsell naming the
   *  limit (the plan, not a permission, is what stops it). */
  inviteGate: ActionGate;
  /** #691: the caller may remove members (`can("member.remove")`). */
  canRemove: boolean;
  /** The latest invite/resend and its one-time link; null when none. */
  lastInvite: LastInvite | null;
  /** #1184: the server can send email, so the Delivery column shows. */
  emailEnabled?: boolean;
  onCopyLink: (url: string) => void;
  onDismissLink: () => void;
  isLoading?: boolean;
  error?: Error | null;
  mutating?: boolean;
  invitesMutating?: boolean;
  /**
   * #1304: start a bulk action on the selected members or invitations.
   * Resolves once the job is enqueued (the dialog closes, the selection
   * clears); rejects on a refusal, shown in the dialog. Omitted = no
   * selection columns.
   */
  onBulkAction?: (req: BulkSeatActionRequest) => Promise<unknown>;
  isBulkStarting?: boolean;
  bulkServerError?: ServerError | null;
  /** A bulk dialog opened or closed: the container resets the start. */
  onBulkDialogChange?: () => void;
}

/** Human seat-usage label: "N / M seats" when a cap is set, else "N members". */
const seatUsageLabel = ({ used, max }: SeatUsage): string =>
  max === null
    ? `${used} member${used === 1 ? "" : "s"}`
    : `${used} / ${max} seats used`;

export const MembersTabUI: React.FC<MembersTabUIProps> = ({
  members,
  zone,
  seatUsage,
  invitations,
  canManageRoles,
  callerUserId,
  assignableRoles,
  onSetRoles,
  groups = [],
  canManageGroups = false,
  onSetGroups,
  onRemoveClick,
  onInviteClick,
  onResend,
  onRevoke,
  inviteGate,
  canRemove,
  lastInvite,
  emailEnabled = false,
  onCopyLink,
  onDismissLink,
  isLoading = false,
  error = null,
  mutating = false,
  invitesMutating = false,
  onBulkAction,
  isBulkStarting = false,
  bulkServerError = null,
  onBulkDialogChange,
}) => {
  // #1304: one selection per table, and the bulk dialog open on it.
  const memberSelection = useTableSelection("members");
  const invitationSelection = useTableSelection("invitations");
  const [seatDialog, setSeatDialog] = React.useState<SeatDialog>(null);
  const [sendEmail, setSendEmail] = React.useState(true);
  const openSeatDialog = (next: SeatDialog) => {
    onBulkDialogChange?.();
    if (next === "resend") setSendEmail(true);
    setSeatDialog(next);
  };
  const roleGate = canManageRoles ? ALLOW : ({ kind: "hide" } as const);
  const removeGate = canRemove ? ALLOW : ({ kind: "hide" } as const);
  const capped = (gate: ActionGate, over: boolean): ActionGate =>
    gate.kind === "hide" || !over
      ? gate
      : { kind: "disable", reason: OVER_CAP_REASON };
  const membersSelectable = !!onBulkAction && (canManageRoles || canRemove);
  const invitationsSelectable = !!onBulkAction;
  const memberCount = memberSelection.count();
  const invitationCount = invitationSelection.count();
  const membersNoun = `${memberCount.toLocaleString()} ${memberCount === 1 ? "member" : "members"}`;
  const invitationsNoun = `${invitationCount.toLocaleString()} ${invitationCount === 1 ? "invitation" : "invitations"}`;
  const startBulk = (
    actionId: BulkSeatActionRequest["actionId"],
    input: Record<string, unknown>
  ) => {
    const selection = actionId.startsWith("member.")
      ? memberSelection
      : invitationSelection;
    onBulkAction?.({
      actionId,
      ids: [...selection.selection.selectedIds],
      input,
    }).then(
      () => {
        setSeatDialog(null);
        selection.clear();
      },
      // Shown in the dialog through bulkServerError.
      () => {}
    );
  };

  // The visible heading names the invitations table (#794).
  const pendingHeadingId = React.useId();
  // #1184: an emailed invite keeps its link one click away, not in the way.
  const [linkShown, setLinkShown] = React.useState(false);
  const lastUrl = lastInvite?.url;
  React.useEffect(() => setLinkShown(false), [lastUrl]);
  const emailed = lastInvite?.delivery === "sent";
  const emailMissed =
    lastInvite?.delivery === "failed" ||
    lastInvite?.delivery === "rate_limited";
  return (
    <Stack spacing={2}>
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        spacing={2}
      >
        <Typography variant="body2" color="text.secondary">
          {seatUsageLabel(seatUsage)}
        </Typography>
        <GatedButton
          variant="contained"
          onClick={onInviteClick}
          gate={inviteGate}
        >
          Invite member
        </GatedButton>
      </Stack>

      {lastInvite && (
        <Alert
          severity={emailMissed ? "warning" : "success"}
          onClose={onDismissLink}
        >
          {emailed && !linkShown ? (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography variant="body2">
                Invitation emailed to {lastInvite.email}.
              </Typography>
              <Button size="small" onClick={() => setLinkShown(true)}>
                Copy link instead
              </Button>
            </Stack>
          ) : (
            <InviteLinkFieldUI url={lastInvite.url} onCopy={onCopyLink} />
          )}
        </Alert>
      )}

      {error ? (
        <StatusMessage variant="error" error={error} />
      ) : isLoading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
          <CircularProgress aria-label="Loading members" />
        </Box>
      ) : (
        <Stack spacing={1}>
          {membersSelectable && (
            <BulkActionBar
              count={memberCount}
              allMatching={false}
              onClear={memberSelection.clear}
            >
              {(bar) => (
                <>
                  <GatedButton
                    size="small"
                    variant="outlined"
                    startIcon={<Icon name={IconName.Add} />}
                    gate={bar.gate(capped(roleGate, memberSelection.overCap))}
                    onClick={() => openSeatDialog("add_role")}
                  >
                    Add role
                  </GatedButton>
                  <GatedButton
                    size="small"
                    variant="outlined"
                    gate={bar.gate(capped(roleGate, memberSelection.overCap))}
                    onClick={() => openSeatDialog("remove_role")}
                  >
                    Remove role
                  </GatedButton>
                  <GatedButton
                    size="small"
                    variant="outlined"
                    color="error"
                    startIcon={<Icon name={IconName.Delete} />}
                    gate={bar.gate(capped(removeGate, memberSelection.overCap))}
                    onClick={() => openSeatDialog("remove")}
                  >
                    Remove
                  </GatedButton>
                </>
              )}
            </BulkActionBar>
          )}
          <MemberListUI
            zone={zone}
            members={members}
            canManageRoles={canManageRoles}
            canRemove={canRemove}
            callerUserId={callerUserId}
            assignableRoles={assignableRoles}
            onSetRoles={onSetRoles}
            groups={groups}
            canManageGroups={canManageGroups}
            onSetGroups={onSetGroups}
            onRemove={onRemoveClick}
            isPending={mutating}
            selection={
              membersSelectable ? memberSelection.selection : undefined
            }
          />
        </Stack>
      )}

      <Divider />
      <Typography variant="subtitle2" id={pendingHeadingId}>
        Pending invitations
      </Typography>
      {invitationsSelectable && (
        <BulkActionBar
          count={invitationCount}
          allMatching={false}
          onClear={invitationSelection.clear}
        >
          {(bar) => (
            <>
              <GatedButton
                size="small"
                variant="outlined"
                startIcon={<Icon name={IconName.Refresh} />}
                gate={bar.gate(capped(ALLOW, invitationSelection.overCap))}
                onClick={() => openSeatDialog("resend")}
              >
                Resend
              </GatedButton>
              <GatedButton
                size="small"
                variant="outlined"
                color="error"
                startIcon={<Icon name={IconName.Block} />}
                gate={bar.gate(capped(ALLOW, invitationSelection.overCap))}
                onClick={() => openSeatDialog("revoke")}
              >
                Revoke
              </GatedButton>
            </>
          )}
        </BulkActionBar>
      )}
      <PendingInvitationListUI
        zone={zone}
        selection={
          invitationsSelectable ? invitationSelection.selection : undefined
        }
        invitations={invitations}
        onResend={onResend}
        onRevoke={onRevoke}
        isPending={invitesMutating}
        showDelivery={emailEnabled}
        aria-labelledby={pendingHeadingId}
      />

      {onBulkAction && (
        <>
          <BulkMemberRoleDialog
            open={seatDialog === "add_role" || seatDialog === "remove_role"}
            mode={seatDialog === "remove_role" ? "remove" : "add"}
            count={memberCount}
            roles={assignableRoles}
            isPending={isBulkStarting}
            serverError={bulkServerError}
            onSubmit={(roleSlug) =>
              startBulk(
                seatDialog === "remove_role"
                  ? "member.remove_role"
                  : "member.add_role",
                { roleSlug }
              )
            }
            onClose={() => openSeatDialog(null)}
          />
          <ConfirmBulkActionDialog
            open={seatDialog === "remove"}
            title="Remove members"
            message={`Remove ${membersNoun} from the organization? They lose access immediately and can be re-invited later. You, and the last owner, are skipped.`}
            confirmLabel={`Remove ${membersNoun}`}
            pendingLabel="Starting…"
            destructive
            isPending={isBulkStarting}
            serverError={bulkServerError}
            onConfirm={() => startBulk("member.remove", {})}
            onClose={() => openSeatDialog(null)}
          />
          <ConfirmBulkActionDialog
            open={seatDialog === "revoke"}
            title="Revoke invitations"
            message={`Revoke ${invitationsNoun}? Their links stop working.`}
            confirmLabel={`Revoke ${invitationsNoun}`}
            pendingLabel="Starting…"
            destructive
            isPending={isBulkStarting}
            serverError={bulkServerError}
            onConfirm={() => startBulk("invitation.revoke", {})}
            onClose={() => openSeatDialog(null)}
          />
          <ConfirmBulkActionDialog
            open={seatDialog === "resend"}
            title="Resend invitations"
            message={`Resend ${invitationsNoun}? Each gets a new link, and its old link stops working.`}
            confirmLabel={`Resend ${invitationsNoun}`}
            pendingLabel="Starting…"
            isPending={isBulkStarting}
            serverError={bulkServerError}
            onConfirm={() =>
              startBulk("invitation.resend", {
                sendEmail: emailEnabled && sendEmail,
              })
            }
            onClose={() => openSeatDialog(null)}
          >
            {emailEnabled && (
              <FormControlLabel
                label="Email the new links"
                control={
                  <Checkbox
                    checked={sendEmail}
                    disabled={isBulkStarting}
                    onChange={(e) => setSendEmail(e.target.checked)}
                  />
                }
              />
            )}
          </ConfirmBulkActionDialog>
        </>
      )}
    </Stack>
  );
};

// ── Container ──────────────────────────────────────────────────────────

/**
 * The Members/Team tab, gated on `member.invite` (#585) — mounted lazily behind Settings
 * › Members, so its queries fire only while active. The server enforces the
 * gate (403) + all mutations; this shapes affordances and surfaces outcomes as
 * toasts. Members can be re-roled / removed; new members are invited by a
 * one-time link, emailed to them when the server can send email (#1184), and
 * pending invites can be resent (fresh link) or revoked.
 */
export const MembersTab: React.FC = () => {
  const zone = useViewerTimeZone();
  const { can } = useCapabilities();
  const { gate } = useActionGate();
  // #622: member-centric group assignment shows only for an entitled org whose
  // caller can manage roles (the same owner/admin capability gates both). Both
  // hooks are called unconditionally (Rules of Hooks) before combining.
  const rbacEntitled = useCustomRbacEntitled();
  const canManageGroups = can("member.role.assign") && rbacEntitled;
  const profileQuery = sdk.auth.profile();
  const membersQuery = sdk.members.list();
  const invitationsQuery = sdk.invitations.list();
  const groupsQuery = sdk.groups.list({ enabled: canManageGroups });
  const setRoles = sdk.members.setRoles();
  const setGroups = sdk.members.setGroups();
  const remove = sdk.members.remove();
  const inviteCreate = sdk.invitations.create();
  const invitationResend = sdk.invitations.resend();
  const invitationRevoke = sdk.invitations.revoke();
  const bulk = useStartBulkAction();
  const toast = useToast();

  const [removeTarget, setRemoveTarget] = useState<Member | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [lastInvite, setLastInvite] = useState<LastInvite | null>(null);
  const [resendTarget, setResendTarget] = useState<InvitationResponse | null>(
    null
  );

  const members = membersQuery.data?.members ?? [];
  const seatUsage: SeatUsage = membersQuery.data?.seatUsage ?? {
    used: 0,
    max: null,
  };
  const emailEnabled = invitationsQuery.data?.emailEnabled ?? false;
  const invitations = (invitationsQuery.data?.invitations ?? []).filter(
    (i) => i.status === "pending"
  );
  const groups: GroupOption[] = (groupsQuery.data?.groups ?? []).map((g) => ({
    id: g.id,
    name: g.name,
  }));
  const assignableRoles = membersQuery.data?.assignableRoles ?? [];
  const capReached = seatUsage.max !== null && seatUsage.used >= seatUsage.max;
  const inviteDisabledReason = capReached
    ? `Seat limit reached (${seatUsage.used} / ${seatUsage.max}). Remove a member or upgrade to invite more.`
    : undefined;
  // #691: the seat cap is a plan limit, so Invite is an upsell to Billing
  // (the tab itself already requires member.invite).
  const inviteGate = gate({
    allowed: true,
    entitled: !capReached,
    upgradeReason: inviteDisabledReason,
  });

  // Identify the caller among the members (by verified email) so the UI can
  // disable removing yourself. Falls back to "" (no self-match) if unknown.
  const callerEmail = profileQuery.data?.profile.email ?? null;
  const callerUserId =
    (callerEmail &&
      members.find((m) => m.email && m.email === callerEmail)?.userId) ||
    "";

  const handleSetRoles = (userId: string, roleSlugs: string[]) => {
    setRoles.mutate(
      { userId, roleSlugs },
      {
        // A caller changing their own roles changes their capabilities.
        invalidate: accessChangeKeys(
          queryKeys.members.root,
          queryKeys.organizations.root
        ),
        toast: { success: "Roles updated", error: "Failed to set roles" },
      }
    );
  };

  const handleSetGroups = (userId: string, groupIds: string[]) => {
    setGroups.mutate(
      { userId, groupIds },
      {
        // A member's group set changes their effective access; refresh the
        // groups list too so memberCount stays accurate.
        invalidate: accessChangeKeys(
          queryKeys.members.root,
          queryKeys.groups.root
        ),
        toast: { success: "Groups updated", error: "Failed to set groups" },
      }
    );
  };

  const handleRemoveConfirm = () => {
    if (!removeTarget) return;
    remove.mutate(
      { userId: removeTarget.userId },
      {
        // A freed seat can change pending-invite affordances.
        invalidate: [queryKeys.members.root, queryKeys.invitations.root],
        toast: { success: "Member removed" },
        onSuccess: () => setRemoveTarget(null),
        // Stay open on error so the server message (e.g. last-owner) shows in
        // the dialog's FormAlert.
      }
    );
  };

  const showOutcome = (invitation: InvitationResponse) =>
    setLastInvite(
      invitation.inviteUrl
        ? {
            url: invitation.inviteUrl,
            email: invitation.email,
            delivery: invitation.emailDelivery?.status ?? "not_requested",
          }
        : null
    );

  const handleInvite = (req: InviteCreateRequest) => {
    inviteCreate.mutate(req, {
      // #970: run by the hook, so they land even if the user navigates away
      // while the invite is pending. #1184: the toast says what the email
      // did, and warns when it didn't go.
      invalidate: [queryKeys.invitations.root, queryKeys.members.root],
      toast: {
        success: (invitation) => invitationOutcomeMessage(invitation),
        successSeverity: invitationOutcomeSeverity,
      },
      onSuccess: (invitation) => {
        showOutcome(invitation);
        setInviteOpen(false);
      },
      // Stay open on error so the server message (cap reached, already a member)
      // shows in the dialog's FormAlert.
    });
  };

  const resend = (
    invitation: InvitationResponse,
    sendEmail: boolean,
    fromDialog: boolean
  ) => {
    invitationResend.mutate(
      { id: invitation.id, sendEmail },
      {
        invalidate: [queryKeys.invitations.root],
        toast: {
          success: (updated) => invitationOutcomeMessage(updated, true),
          successSeverity: invitationOutcomeSeverity,
          // From the dialog, its FormAlert shows the error instead.
          ...(fromDialog ? {} : { error: "Failed to resend" }),
        },
        onSuccess: (updated) => {
          showOutcome(updated);
          setResendTarget(null);
        },
      }
    );
  };

  // #1184: with email on, Resend asks whether to email the new link; with it
  // off there's nothing to choose, so it resends at once, as before.
  const handleResend = (invitation: InvitationResponse) => {
    if (emailEnabled) {
      invitationResend.reset();
      setResendTarget(invitation);
    } else resend(invitation, false, false);
  };

  const handleRevoke = (invitation: InvitationResponse) => {
    invitationRevoke.mutate(
      { id: invitation.id },
      {
        invalidate: [queryKeys.invitations.root, queryKeys.members.root],
        toast: { success: "Invitation revoked", error: "Failed to revoke" },
      }
    );
  };

  const handleBulkAction = (req: BulkSeatActionRequest) =>
    bulk.start(
      {
        actionId: req.actionId,
        target: {
          kind: req.actionId.startsWith("member.") ? "member" : "invitation",
        },
        selection: { kind: "ids", ids: req.ids },
        input: req.input,
      },
      {
        refreshKeys: req.actionId.startsWith("member.")
          ? // A caller changing their own roles changes their capabilities;
            // a freed seat changes pending-invite affordances.
            accessChangeKeys(
              queryKeys.members.root,
              queryKeys.organizations.root,
              queryKeys.invitations.root
            )
          : [queryKeys.invitations.root, queryKeys.members.root],
      }
    );

  const handleCopyLink = (url: string) => {
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy — select the link and copy it manually")
    );
  };

  return (
    <>
      <MembersTabUI
        zone={zone}
        members={members}
        seatUsage={seatUsage}
        invitations={invitations}
        canManageRoles={can("member.role.assign")}
        callerUserId={callerUserId}
        assignableRoles={assignableRoles}
        onSetRoles={handleSetRoles}
        groups={groups}
        canManageGroups={canManageGroups}
        onSetGroups={handleSetGroups}
        onRemoveClick={setRemoveTarget}
        onInviteClick={() => setInviteOpen(true)}
        onResend={handleResend}
        onRevoke={handleRevoke}
        inviteGate={inviteGate}
        canRemove={can("member.remove")}
        lastInvite={lastInvite}
        emailEnabled={emailEnabled}
        onCopyLink={handleCopyLink}
        onDismissLink={() => setLastInvite(null)}
        isLoading={membersQuery.isLoading}
        error={membersQuery.error}
        mutating={setRoles.isPending || setGroups.isPending || remove.isPending}
        invitesMutating={
          invitationResend.isPending || invitationRevoke.isPending
        }
        onBulkAction={handleBulkAction}
        isBulkStarting={bulk.isPending}
        bulkServerError={toServerError(bulk.error)}
        onBulkDialogChange={() => bulk.reset()}
      />
      <RemoveMemberDialog
        open={removeTarget !== null}
        onClose={() => {
          remove.reset();
          setRemoveTarget(null);
        }}
        member={removeTarget}
        onConfirm={handleRemoveConfirm}
        isPending={remove.isPending}
        serverError={toServerError(remove.error)}
      />
      <InviteMemberDialog
        open={inviteOpen}
        onClose={() => {
          inviteCreate.reset();
          setInviteOpen(false);
        }}
        onSubmit={handleInvite}
        isPending={inviteCreate.isPending}
        serverError={toServerError(inviteCreate.error)}
        emailEnabled={emailEnabled}
      />
      <ResendInvitationDialogUI
        open={resendTarget !== null}
        onClose={() => {
          invitationResend.reset();
          setResendTarget(null);
        }}
        email={resendTarget?.email ?? null}
        onConfirm={(sendEmail) => {
          if (resendTarget) resend(resendTarget, sendEmail, true);
        }}
        isPending={invitationResend.isPending}
        serverError={toServerError(invitationResend.error)}
      />
    </>
  );
};
