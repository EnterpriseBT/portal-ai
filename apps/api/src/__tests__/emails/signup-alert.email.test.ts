/**
 * The sign-up alert (#1230): what sales needs to follow up with a new
 * self-serve owner, with every user-controlled value escaped.
 */

import { describe, it, expect } from "@jest/globals";

import { renderSignupAlertEmail } from "../../emails/signup-alert.email.js";

// 2026-12-08T14:05:09Z
const SIGNED_UP = Date.UTC(2026, 11, 8, 14, 5, 9);

const base = {
  to: "admin@portalsai.io",
  ownerName: "Sam Rivera",
  ownerEmail: "sam@example.com",
  organizationName: "My Organization",
  organizationId: "0b7f9b8e-1d2c-4a5b-9c3d-2e1f0a9b8c7d",
  signedUpAt: SIGNED_UP,
  tierName: "Standard",
};

describe("renderSignupAlertEmail", () => {
  it("names the owner, their email, the organization, the UTC time and the tier", () => {
    const email = renderSignupAlertEmail(base);

    expect(email.kind).toBe("signup_alert");
    expect(email.to).toBe("admin@portalsai.io");
    expect(email.subject).toBe("New sign-up: Sam Rivera");
    for (const part of [email.text, email.html]) {
      expect(part).toContain("Sam Rivera");
      expect(part).toContain("sam@example.com");
      expect(part).toContain("My Organization");
      expect(part).toContain(base.organizationId);
      expect(part).toContain("2026-12-08T14:05:09Z");
      expect(part).toContain("Standard");
    }
  });

  it("has no link: sales replies to the owner's address", () => {
    const email = renderSignupAlertEmail(base);
    expect(email.html).not.toMatch(/<a\s/);
    expect(email.text).not.toMatch(/https?:\/\//);
  });

  it("names the owner by email in the subject when they have no name", () => {
    const email = renderSignupAlertEmail({ ...base, ownerName: null });
    expect(email.subject).toBe("New sign-up: sam@example.com");
    expect(email.text).toContain("(no name)");
  });

  it("treats a name or address of only control characters as missing", () => {
    const email = renderSignupAlertEmail({ ...base, ownerName: "\u0000\r\n" });
    expect(email.subject).toBe("New sign-up: sam@example.com");
    expect(email.text).toContain("Owner: (no name)");
    const none = renderSignupAlertEmail({
      ...base,
      ownerName: "\u0007",
      ownerEmail: "\u0000",
    });
    expect(none.subject).toBe("New sign-up: a new owner");
    expect(none.text).toContain("Email: (no email)");
  });

  it("escapes HTML and flattens the subject", () => {
    const email = renderSignupAlertEmail({
      ...base,
      ownerName: "<img src=x onerror=alert(1)>\r\nBcc: x@y.co",
      organizationName: "Acme & <Sons>",
    });
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(email.html).toContain("Acme &amp; &lt;Sons&gt;");
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  it("caps a long name in the subject", () => {
    const email = renderSignupAlertEmail({
      ...base,
      ownerName: "N".repeat(300),
    });
    expect(email.subject.length).toBeLessThanOrEqual(80);
    expect(email.subject.endsWith("…")).toBe(true);
  });
});
