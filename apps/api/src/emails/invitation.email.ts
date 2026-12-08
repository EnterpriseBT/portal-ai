/**
 * The invitation email (#1184): who invited them, to which organization, at
 * which role, until when, and the accept link. The inviter can't add text of
 * their own, and every name they control is escaped.
 */

import type { OrgRole } from "@portalai/core/models";

import type { OutboundEmail } from "../services/transports/mail-transport.js";
import { escapeHtml, headerName, headerSafe } from "./escape.util.js";
import { renderEmailLayout } from "./layout.util.js";

export interface InvitationEmailInput {
  to: string;
  organizationName: string;
  inviterName: string;
  role: OrgRole;
  /** Epoch ms. */
  expiresAt: number;
  /** The accept link, carrying the plaintext token. */
  inviteUrl: string;
}

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "14 December 2026", in UTC so every recipient reads the same date. */
export function formatExpiryDate(epochMs: number): string {
  return DATE.format(new Date(epochMs));
}

const article = (role: string): string => (/^[aeiou]/i.test(role) ? "an" : "a");

export function renderInvitationEmail(
  input: InvitationEmailInput
): OutboundEmail {
  const org = headerSafe(input.organizationName);
  const inviter = headerSafe(input.inviterName);
  const role = input.role;
  const expires = formatExpiryDate(input.expiresAt);

  const subject = headerSafe(
    `${headerName(inviter)} invited you to ${headerName(org)} on Portals AI`
  );

  const text = [
    `${inviter} invited you to join ${org} on Portals AI as ${article(role)} ${role}.`,
    "",
    "Accept the invitation:",
    input.inviteUrl,
    "",
    `The invitation expires on ${expires}. Sign in with this email address (${input.to}) to accept it.`,
    "",
    "If you weren't expecting this, you can ignore this email. Nothing happens unless you accept.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: `You're invited to ${escapeHtml(org)}`,
    paragraphs: [
      `${escapeHtml(inviter)} invited you to join <strong>${escapeHtml(org)}</strong> on Portals AI as ${article(role)} ${escapeHtml(role)}.`,
      `Sign in with this email address (${escapeHtml(input.to)}) to accept.`,
    ],
    action: { label: "Accept the invitation", url: input.inviteUrl },
    footer: [
      `The invitation expires on ${expires}.`,
      "If you weren't expecting this, you can ignore this email. Nothing happens unless you accept.",
    ],
  });

  return { kind: "invitation", to: input.to, subject, text, html };
}
