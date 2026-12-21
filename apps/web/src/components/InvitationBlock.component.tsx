import React, { useState } from "react";

import Chip from "@mui/material/Chip";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";
import {
  DateTimeText,
  GatedButton,
  pendingGate,
  Stack,
  Typography,
  type ActionGate,
} from "@portalai/core/ui";
import type { InvitationBlockContent } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { decideActionGate } from "../utils/action-gate.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { useToast } from "../utils/toast.context";
import { toServerError } from "../utils/api.util";
import {
  invitationOutcomeMessage,
  invitationOutcomeSeverity,
} from "../utils/invitation-delivery.util";
import { InviteLinkDialogUI } from "./InviteLinkDialog.component";
import { ResendInvitationDialogUI } from "./ResendInvitationDialog.component";

const ROLE_LABEL: Record<InvitationBlockContent["role"], string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export interface InvitationBlockUIProps {
  content: InvitationBlockContent;
  /** The expiry to show: the tool's, or a newer one after a resend. */
  expiresAt: number;
  /** The zone the expiry date is in (#1407). */
  zone: DisplayZone;
  /** Whether the viewer may get a link, and whether one is being made. */
  getLinkGate: ActionGate;
  onGetLink: () => void;
}

/**
 * An invitation the assistant made or found (#847): who it's for, the role
 * they'll get and when it expires, with a "Get invite link" button. The block
 * never holds the link: the button asks for a fresh one, shown in a dialog.
 */
export const InvitationBlockUI: React.FC<InvitationBlockUIProps> = ({
  content,
  expiresAt,
  zone,
  getLinkGate,
  onGetLink,
}) => (
  <Card
    variant="outlined"
    component="section"
    aria-label={`Invitation: ${content.email}`}
    data-testid="invitation-block"
  >
    <CardContent>
      <Stack spacing={1.5}>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
          <Typography variant="subtitle2" component="p">
            {content.email}
          </Typography>
          <Chip
            label={ROLE_LABEL[content.role]}
            size="small"
            variant="outlined"
          />
        </Stack>
        <Typography variant="body2" color="text.secondary">
          Invitation pending · expires{" "}
          <DateTimeText
            value={expiresAt}
            zone={zone}
            precision="date"
            variant="absolute-bare"
          />
        </Typography>
        {content.emailDelivery?.status === "sent" && (
          <Typography variant="body2">Emailed to {content.email}</Typography>
        )}
        <Stack direction="row">
          <GatedButton
            type="button"
            variant="outlined"
            gate={getLinkGate}
            onClick={onGetLink}
          >
            Get invite link
          </GatedButton>
        </Stack>
      </Stack>
    </CardContent>
  </Card>
);

export interface InvitationBlockProps {
  content: InvitationBlockContent;
}

/**
 * Wires the block: "Get invite link" calls the resend endpoint Settings →
 * Members uses, which rotates the token, and opens the fresh link in a
 * dialog. The link lives only in this component's state and is dropped when
 * the dialog closes, so it never reaches the stored conversation.
 *
 * #1184: when the server can send email, a new link would stop the one
 * already in the invitee's inbox, so the button first asks, as Members'
 * Resend does, whether to email the new link. "Emailed to" follows the
 * invitations list (the current link's sends), not the stored tool result.
 */
export const InvitationBlock: React.FC<InvitationBlockProps> = ({
  content,
}) => {
  const zone = useViewerTimeZone();
  const { can } = useCapabilities();
  const toast = useToast();
  const resend = sdk.invitations.resend();
  const canInvite = can("member.invite");
  // The org's pending invitations, as Settings → Members lists them (one
  // cached query for every block). The stored block is the tool's result at
  // the time; the list says whether the *current* link was emailed, so a
  // block reloaded after its link was replaced doesn't claim an old email.
  const pending = sdk.invitations.list({ enabled: canInvite });
  const listed = pending.data?.invitations.find(
    (inv) => inv.id === content.invitationId
  );
  const [url, setUrl] = useState<string | null>(null);
  // A resend extends the expiry; show the new one rather than the tool's.
  const [expiresAt, setExpiresAt] = useState(content.expiresAt);
  // What a resend from this block did; it outranks the list until that
  // refetches.
  const [resent, setResent] = useState<
    InvitationBlockContent["emailDelivery"] | null
  >(null);
  const [confirming, setConfirming] = useState(false);
  const emailDelivery =
    resent !== null
      ? resent
      : listed
        ? listed.emailStatus === "sent"
          ? { status: "sent" as const }
          : undefined
        : content.emailDelivery;
  const emailOn =
    pending.data?.emailEnabled ??
    (content.emailDelivery !== undefined &&
      content.emailDelivery.status !== "not_requested");

  const permitted = decideActionGate({ allowed: canInvite });
  const getLinkGate =
    permitted.kind === "allow"
      ? pendingGate(resend.isPending, "Generating a link…")
      : permitted;

  const getLink = (sendEmail: boolean, fromDialog: boolean) => {
    resend.mutate(
      { id: content.invitationId, sendEmail },
      {
        invalidate: [queryKeys.invitations.root],
        toast: {
          ...(sendEmail
            ? {
                success: (updated) => invitationOutcomeMessage(updated, true),
                successSeverity: invitationOutcomeSeverity,
              }
            : {}),
          // A refusal (revoked, accepted, no access) shows the server's own
          // message; this is only the fallback. From the dialog, its
          // FormAlert shows it instead.
          ...(fromDialog ? {} : { error: "Couldn't generate a link" }),
        },
        onSuccess: (updated) => {
          setConfirming(false);
          setExpiresAt(updated.expiresAt);
          setResent(updated.emailDelivery);
          setUrl(updated.inviteUrl ?? null);
        },
      }
    );
  };

  const handleGetLink = () => {
    if (emailOn) {
      resend.reset();
      setConfirming(true);
    } else getLink(false, false);
  };

  const handleCopy = (link: string) => {
    navigator.clipboard.writeText(link).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy — select the link and copy it manually")
    );
  };

  return (
    <>
      <InvitationBlockUI
        zone={zone}
        content={{ ...content, emailDelivery }}
        expiresAt={expiresAt}
        getLinkGate={getLinkGate}
        onGetLink={handleGetLink}
      />
      <InviteLinkDialogUI
        open={url !== null}
        email={content.email}
        url={url}
        onCopy={handleCopy}
        onClose={() => setUrl(null)}
      />
      <ResendInvitationDialogUI
        open={confirming}
        onClose={() => {
          resend.reset();
          setConfirming(false);
        }}
        email={content.email}
        onConfirm={(sendEmail) => getLink(sendEmail, true)}
        isPending={resend.isPending}
        serverError={toServerError(resend.error)}
      />
    </>
  );
};
