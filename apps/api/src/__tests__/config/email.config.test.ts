/**
 * Email config + boot guard (#1184). Pure over an injected env, so each
 * provider's rules are tested without module reloads; the SMTP check takes an
 * injected verifier and sleep, so its retries run instantly.
 */

import { describe, it, expect, jest } from "@jest/globals";

import {
  assertEmailConfig,
  resolveEmailConfig,
  EmailConfigError,
  SMTP_VERIFY_BACKOFF_MS,
} from "../../config/email.config.js";
import type { EmailBootDeps, EmailEnv } from "../../config/email.config.js";

const smtpEnv: EmailEnv = {
  EMAIL_PROVIDER: "smtp",
  EMAIL_FROM: "invitations@mail.example.com",
  SMTP_HOST: "relay.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "relay-user",
  SMTP_PASSWORD: "hunter2-relay-password",
};

const okDeps = (): EmailBootDeps => ({
  verifySmtp: jest.fn(async () => undefined),
  classify: () => "auth",
  sleep: jest.fn(async () => undefined),
});

describe("resolveEmailConfig", () => {
  it("is off when EMAIL_PROVIDER is unset, with the default daily limit", () => {
    const { config, warnings } = resolveEmailConfig({});
    expect(config).toEqual({
      provider: "off",
      invitationDailyLimit: 100,
      signupAlertTo: null,
    });
    expect(warnings).toEqual([]);
  });

  it("warns, without failing, when email is off but sending settings are set", () => {
    const { config, warnings } = resolveEmailConfig({
      EMAIL_FROM: "a@b.co",
      SMTP_HOST: "relay",
    });
    expect(config.provider).toBe("off");
    expect(warnings[0]).toMatch(/EMAIL_FROM, SMTP_HOST/);
  });

  it("refuses an unknown provider", () => {
    expect(() => resolveEmailConfig({ EMAIL_PROVIDER: "sendgrid" })).toThrow(
      /EMAIL_PROVIDER "sendgrid" is not one of: ses, smtp, off/
    );
  });

  it("requires EMAIL_FROM for ses, and resolves the optional SES settings", () => {
    expect(() => resolveEmailConfig({ EMAIL_PROVIDER: "ses" })).toThrow(
      /EMAIL_FROM is required when EMAIL_PROVIDER=ses/
    );
    const { config } = resolveEmailConfig({
      EMAIL_PROVIDER: "ses",
      EMAIL_FROM: "invitations@mail.example.com",
      SES_CONFIGURATION_SET: "portalai-dev-email",
    });
    expect(config).toMatchObject({
      provider: "ses",
      from: { address: "invitations@mail.example.com", name: "Portals AI" },
      ses: { configurationSet: "portalai-dev-email", region: undefined },
    });
  });

  it("requires host and a valid port for smtp, and lists every problem at once", () => {
    let message = "";
    try {
      resolveEmailConfig({
        EMAIL_PROVIDER: "smtp",
        EMAIL_FROM: "x@y.co",
        SMTP_PORT: "70000",
        SMTP_SECURITY: "none",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(EmailConfigError);
      message = (err as Error).message;
    }
    expect(message).toMatch(/SMTP_HOST is required/);
    expect(message).toMatch(/SMTP_PORT must be a port number/);
    expect(message).toMatch(/SMTP_SECURITY must be one of: tls, starttls/);
  });

  it("refuses SMTP_USER without SMTP_PASSWORD", () => {
    expect(() =>
      resolveEmailConfig({ ...smtpEnv, SMTP_PASSWORD: undefined })
    ).toThrow(/SMTP_USER and SMTP_PASSWORD must be set together/);
  });

  it("refuses a display name that could break the From header", () => {
    expect(() =>
      resolveEmailConfig({
        ...smtpEnv,
        EMAIL_FROM_NAME: "Portals\r\nBcc: x@y.co",
      })
    ).toThrow(/EMAIL_FROM_NAME must be printable ASCII/);
    expect(() =>
      resolveEmailConfig({ ...smtpEnv, EMAIL_FROM: '"Portals" <a@b.co>' })
    ).toThrow(/EMAIL_FROM must be a single email address/);
  });

  describe("SIGNUP_ALERT_EMAIL (#1230)", () => {
    const ses: EmailEnv = {
      EMAIL_PROVIDER: "ses",
      EMAIL_FROM: "invitations@mail.example.com",
    };

    it("is off when unset, empty or none", () => {
      for (const v of [undefined, "", "  ", "none", "NONE"]) {
        const { config, warnings } = resolveEmailConfig({
          ...ses,
          SIGNUP_ALERT_EMAIL: v,
        });
        expect(config.signupAlertTo).toBeNull();
        expect(warnings).toEqual([]);
      }
    });

    it("takes one address when email can send", () => {
      for (const env of [ses, smtpEnv]) {
        const { config } = resolveEmailConfig({
          ...env,
          SIGNUP_ALERT_EMAIL: " admin@portalsai.io ",
        });
        expect(config.signupAlertTo).toBe("admin@portalsai.io");
      }
    });

    it("refuses anything but one address, naming the variable", () => {
      for (const v of [
        "bad@",
        "a@b.co,c@d.co",
        "Sales <sales@example.com>",
        "a@b.co\r\nBcc: x@y.co",
        `${"a".repeat(250)}@b.co`,
      ]) {
        expect(() =>
          resolveEmailConfig({ ...ses, SIGNUP_ALERT_EMAIL: v })
        ).toThrow(/SIGNUP_ALERT_EMAIL must be a single email address/);
      }
    });

    it("is ignored, with a warning, while email is off", () => {
      const { config, warnings } = resolveEmailConfig({
        SIGNUP_ALERT_EMAIL: "admin@portalsai.io",
      });
      expect(config.signupAlertTo).toBeNull();
      expect(warnings.join(" ")).toMatch(/SIGNUP_ALERT_EMAIL/);
    });

    it("doesn't warn for none while email is off", () => {
      const { warnings } = resolveEmailConfig({ SIGNUP_ALERT_EMAIL: "none" });
      expect(warnings).toEqual([]);
    });
  });

  it("refuses a daily limit below 1", () => {
    expect(() =>
      resolveEmailConfig({ INVITATION_EMAIL_DAILY_LIMIT: "0" })
    ).toThrow(/INVITATION_EMAIL_DAILY_LIMIT/);
  });
});

describe("assertEmailConfig", () => {
  it("verifies an SMTP relay once when it answers", async () => {
    const deps = okDeps();
    const { config } = await assertEmailConfig(deps, smtpEnv);
    expect(config.provider).toBe("smtp");
    expect(deps.verifySmtp).toHaveBeenCalledTimes(1);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it("retries the SMTP check three times with backoff, then fails naming the relay but not the password", async () => {
    const deps: EmailBootDeps = {
      verifySmtp: jest.fn(async () => {
        throw new Error("535 auth failed for hunter2-relay-password");
      }),
      classify: () => "auth",
      sleep: jest.fn(async () => undefined),
    };
    let message = "";
    try {
      await assertEmailConfig(deps, smtpEnv);
    } catch (err) {
      expect(err).toBeInstanceOf(EmailConfigError);
      message = (err as Error).message;
    }
    expect(deps.verifySmtp).toHaveBeenCalledTimes(4);
    expect((deps.sleep as jest.Mock).mock.calls.map((c) => c[0])).toEqual([
      ...SMTP_VERIFY_BACKOFF_MS,
    ]);
    expect(message).toMatch(/relay\.example\.com:587/);
    expect(message).toMatch(/\(auth\)/);
    expect(message).not.toContain("hunter2");
  });

  it("succeeds when the relay recovers within the retries", async () => {
    let calls = 0;
    const deps: EmailBootDeps = {
      verifySmtp: jest.fn(async () => {
        calls += 1;
        if (calls < 3) throw new Error("ECONNREFUSED");
      }),
      classify: () => "connection",
      sleep: jest.fn(async () => undefined),
    };
    await expect(assertEmailConfig(deps, smtpEnv)).resolves.toBeDefined();
    expect(deps.verifySmtp).toHaveBeenCalledTimes(3);
  });

  it("makes no connection for ses or off", async () => {
    const deps = okDeps();
    await assertEmailConfig(deps, {});
    await assertEmailConfig(deps, {
      EMAIL_PROVIDER: "ses",
      EMAIL_FROM: "a@b.co",
    });
    expect(deps.verifySmtp).not.toHaveBeenCalled();
  });
});
