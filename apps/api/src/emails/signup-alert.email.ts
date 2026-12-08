/**
 * The sign-up alert (#1230), sent to the operator's `SIGNUP_ALERT_EMAIL` when
 * a self-serve sign-up provisions a new organization, so sales can follow up
 * with its owner. It carries no link: the reader replies to the owner.
 *
 * The owner's name and the organization's name are user-controlled, so they
 * are escaped in HTML and flattened in the subject, as #1184's emails are.
 */

import type { OutboundEmail } from "../services/transports/mail-transport.js";
import { escapeHtml, headerName, headerSafe } from "./escape.util.js";
import { renderEmailLayout } from "./layout.util.js";

export interface SignupAlertEmailInput {
  to: string;
  ownerName: string | null;
  ownerEmail: string | null;
  organizationName: string;
  organizationId: string;
  /** Epoch ms; written in UTC. */
  signedUpAt: number;
  tierName: string;
}

/** `2026-12-08T14:05:09Z`: second precision, unambiguous across inboxes. */
function utc(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function renderSignupAlertEmail(
  input: SignupAlertEmailInput
): OutboundEmail {
  // Flatten first, then test: a value of only control characters is empty.
  const name = headerSafe(input.ownerName ?? "") || null;
  // The address isn't capped in the body (an address can run to 254).
  const email = headerSafe(input.ownerEmail ?? "")
    ? (input.ownerEmail ?? "").trim()
    : null;
  const who = name ?? (email && headerSafe(email)) ?? "a new owner";
  const subject = headerSafe(`New sign-up: ${headerName(who)}`);

  const rows: [string, string][] = [
    ["Owner", name ?? "(no name)"],
    ["Email", email ?? "(no email)"],
    ["Organization", headerSafe(input.organizationName)],
    ["Organization id", input.organizationId],
    ["Signed up", utc(input.signedUpAt)],
    ["Tier", headerSafe(input.tierName)],
  ];

  const text = [
    "Someone signed up for Portals AI and a new organization was created for them.",
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
  ].join("\n");

  const html = renderEmailLayout({
    heading: "New sign-up",
    paragraphs: [
      "Someone signed up for Portals AI and a new organization was created for them.",
      ...rows.map(([k, v]) => `<strong>${k}:</strong> ${escapeHtml(v)}`),
    ],
    footer: [],
  });

  return { kind: "signup_alert", to: input.to, subject, text, html };
}
