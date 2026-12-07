/**
 * The organization-ready email (#1184), sent to the owner an operator named on
 * `portalai org create --owner-email`. It carries a sign-in link, never a
 * token: the owner is already a member.
 */

import type { OutboundEmail } from "../services/transports/mail-transport.js";
import { escapeHtml, headerName, headerSafe } from "./escape.util.js";
import { renderEmailLayout } from "./layout.util.js";

export interface OrganizationReadyEmailInput {
  to: string;
  organizationName: string;
  /** The web app's origin; the owner signs in there. */
  signInUrl: string;
}

export function renderOrganizationReadyEmail(
  input: OrganizationReadyEmailInput
): OutboundEmail {
  const org = headerSafe(input.organizationName);
  const subject = headerSafe(
    `Your organization ${headerName(org)} is ready on Portals AI`
  );

  const text = [
    `Your organization ${org} is ready on Portals AI, and you're its owner.`,
    "",
    "Sign in to get started:",
    input.signInUrl,
    "",
    `Sign in with this email address (${input.to}).`,
  ].join("\n");

  const html = renderEmailLayout({
    heading: `${escapeHtml(org)} is ready`,
    paragraphs: [
      `Your organization <strong>${escapeHtml(org)}</strong> is ready on Portals AI, and you're its owner.`,
      `Sign in with this email address (${escapeHtml(input.to)}) to get started.`,
    ],
    action: { label: "Sign in", url: input.signInUrl },
    footer: [],
  });

  return { kind: "organization_ready", to: input.to, subject, text, html };
}
