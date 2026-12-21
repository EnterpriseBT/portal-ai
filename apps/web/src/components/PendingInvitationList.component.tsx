import React from "react";

import { IconButton, Tooltip, Chip } from "@mui/material";

import {
  DateTimeText,
  DataTable,
  Icon,
  IconName,
  type DataTableColumn,
  type DataTableSelection,
} from "@portalai/core/ui";
import type { InvitationResponse } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";

import { isPast } from "../utils/relative-time.util";
import { EMAIL_STATUS_LABEL } from "../utils/invitation-delivery.util";

export interface PendingInvitationListUIProps {
  invitations: InvitationResponse[];
  /** The zone its dates are in (#1407). */
  zone: DisplayZone;
  onResend: (invitation: InvitationResponse) => void;
  onRevoke: (invitation: InvitationResponse) => void;
  /** A mutation is in flight — disable the row controls. */
  isPending?: boolean;
  /** Current epoch ms, injected for test determinism; defaults to now. */
  now?: number;
  /** Show the Delivery column (#1184): on when the server can send email. */
  showDelivery?: boolean;
  /** A visible heading that names the table (#794); else it's "Pending invitations". */
  "aria-labelledby"?: string;
  /** #1304: row selection for bulk actions, by invitation id. Omitted = none. */
  selection?: DataTableSelection;
}

/**
 * Pure pending-invitations table (#585). Rows are the org's pending-active
 * invites; each offers Resend (mints a fresh link — the original token is
 * hashed and unrecoverable) and Revoke. An invite past its expiry is flagged
 * but still resendable. The server enforces all mutations; this shapes the
 * affordances.
 */
export const PendingInvitationListUI: React.FC<
  PendingInvitationListUIProps
> = ({
  invitations,
  zone,
  onResend,
  onRevoke,
  isPending = false,
  now,
  showDelivery = false,
  "aria-labelledby": labelledBy,
  selection,
}) => {
  const columns: DataTableColumn[] = [
    { key: "email", label: "Email", render: (v) => (v ? String(v) : "—") },
    {
      key: "role",
      label: "Role",
      render: (v) => <Chip size="small" variant="outlined" label={String(v)} />,
    },
    {
      key: "expiresAt",
      label: "Expires",
      render: (v) => {
        const expired = isPast(Number(v), now);
        const when = (
          <DateTimeText
            value={Number(v)}
            zone={zone}
            precision="date"
            variant="absolute-bare"
          />
        );
        return expired ? (
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label="Expired"
          />
        ) : (
          when
        );
      },
    },
    ...(showDelivery
      ? [
          {
            key: "emailStatus",
            label: "Delivery",
            // The text carries the status; the colour only repeats it.
            render: (v: unknown) => {
              const status = v as InvitationResponse["emailStatus"];
              if (!status) return "—";
              return (
                <Chip
                  size="small"
                  variant="outlined"
                  color={status === "sent" ? "default" : "warning"}
                  label={EMAIL_STATUS_LABEL[status]}
                />
              );
            },
          } satisfies DataTableColumn,
        ]
      : []),
    {
      key: "actions",
      label: "",
      headerLabel: "Actions",
      render: (_v, row) => {
        const invitation = row as unknown as InvitationResponse;
        return (
          <>
            <Tooltip title="Resend — generates a new link">
              <span>
                <IconButton
                  size="small"
                  disabled={isPending}
                  onClick={() => onResend(invitation)}
                  aria-label={`Resend invitation to ${invitation.email}`}
                >
                  <Icon name={IconName.Refresh} fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Revoke">
              <span>
                <IconButton
                  size="small"
                  color="error"
                  disabled={isPending}
                  onClick={() => onRevoke(invitation)}
                  aria-label={`Revoke invitation to ${invitation.email}`}
                >
                  <Icon name={IconName.Block} fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </>
        );
      },
    },
  ];

  return (
    <DataTable
      {...(labelledBy
        ? { "aria-labelledby": labelledBy }
        : { label: "Pending invitations" })}
      columns={columns}
      rows={invitations as unknown as Record<string, unknown>[]}
      emptyMessage="No pending invitations."
      {...(selection
        ? {
            selection,
            getRowId: (row: Record<string, unknown>) => String(row.id),
            rowSelectLabel: (row: Record<string, unknown>) =>
              `Select the invitation to ${String(row.email)}`,
          }
        : {})}
    />
  );
};
