/**
 * Invitation and organization-ready emails (#1184): what they say, and that a
 * value the inviter controls (organization name, inviter name) can't inject
 * markup or a header.
 */

import { describe, it, expect } from "@jest/globals";

import { renderInvitationEmail } from "../../emails/invitation.email.js";
import { renderOrganizationReadyEmail } from "../../emails/organization-ready.email.js";
import { escapeHtml, headerSafe } from "../../emails/escape.util.js";

const LINK =
  "https://app.portalsai.io/invitations/accept?token=" + "a".repeat(64);
// 2026-12-14T15:30:00Z
const EXPIRES = Date.UTC(2026, 11, 14, 15, 30);

const base = {
  to: "sam@example.com",
  organizationName: "Acme Logistics",
  inviterName: "Alex Kim",
  role: "admin" as const,
  expiresAt: EXPIRES,
  inviteUrl: LINK,
};

describe("renderInvitationEmail", () => {
  it("names the organization, inviter, role and expiry date, and carries the link in both parts", () => {
    const email = renderInvitationEmail(base);

    expect(email.kind).toBe("invitation");
    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe(
      "Alex Kim invited you to Acme Logistics on Portals AI"
    );
    for (const part of [email.text, email.html]) {
      expect(part).toContain("Acme Logistics");
      expect(part).toContain("Alex Kim");
      expect(part).toContain("admin");
      expect(part).toContain("14 December 2026");
    }
    expect(email.text).toContain(LINK);
    expect(email.html).toContain(`href="${LINK}"`);
  });

  it("escapes markup in the organization and inviter names", () => {
    const email = renderInvitationEmail({
      ...base,
      organizationName: `<script>alert(1)</script>`,
      inviterName: `<img src=x onerror="steal()">`,
    });

    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(email.html).toContain(
      "&lt;img src=x onerror=&quot;steal()&quot;&gt;"
    );
  });

  it("keeps the subject to one header line, however the names are written", () => {
    const email = renderInvitationEmail({
      ...base,
      organizationName: "Acme\r\nBcc: everyone@example.com",
      inviterName: "A".repeat(400),
    });

    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.subject.length).toBeLessThanOrEqual(200);
    expect(email.subject).toContain("Acme Bcc: everyone@example.com");
  });
});

describe("renderOrganizationReadyEmail", () => {
  it("tells the owner their organization is ready, with a sign-in link and no token", () => {
    const email = renderOrganizationReadyEmail({
      to: "owner@example.com",
      organizationName: "Harborview <Supply>",
      signInUrl: "https://app.portalsai.io",
    });

    expect(email.kind).toBe("organization_ready");
    expect(email.subject).toBe(
      "Your organization Harborview <Supply> is ready on Portals AI"
    );
    expect(email.text).toContain("https://app.portalsai.io");
    expect(email.html).toContain('href="https://app.portalsai.io"');
    expect(email.html).toContain("Harborview &lt;Supply&gt;");
    expect(`${email.text}${email.html}`).not.toMatch(/token=/);
  });
});

describe("escape helpers", () => {
  it("escapes the five HTML-significant characters and strips control characters from a header", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    expect(headerSafe("a\u0000b\tc\nd")).toBe("a b c d");
  });
});
