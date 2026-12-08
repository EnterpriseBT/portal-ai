/**
 * SignupAlertService (#1230): one alert per call when an install has a
 * recipient and can send; nothing otherwise; never a throw, and nothing
 * personal in its log lines.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import { Writable } from "node:stream";

const findBySlug =
  jest.fn<(slug: string) => Promise<{ displayName: string } | undefined>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { tiers: { findBySlug } } },
}));

const { SignupAlertService } =
  await import("../../services/signup-alert.service.js");
const { MailerService } = await import("../../services/mailer.service.js");
const { environment } = await import("../../environment.js");
const { logger } = await import("../../utils/logger.util.js");
import type {
  MailTransport,
  OutboundEmail,
} from "../../services/mailer.service.js";

const USER = {
  id: "u-1",
  name: "Sam Rivera",
  email: "sam@example.com",
} as never;
const ORG = {
  id: "org-1",
  name: "My Organization",
  tier: "standard",
  created: Date.UTC(2026, 11, 8, 14, 5, 9),
} as never;

const EMAIL_KEYS = [
  "EMAIL_PROVIDER",
  "EMAIL_FROM",
  "SIGNUP_ALERT_EMAIL",
] as const;
const saved: Record<string, string | undefined> = {};
const env = environment as unknown as Record<string, string | undefined>;

let sent: OutboundEmail[] = [];
const transport = (
  send: MailTransport["send"] = async (m) => {
    sent.push(m);
    return { messageId: "msg-1" };
  }
): MailTransport => ({ provider: "ses", send });

const captureLogs = async () => {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const pino = (await import("pino")).default;
  const capture = pino({}, sink);
  (
    jest.spyOn(logger, "child") as unknown as jest.Mock<() => unknown>
  ).mockImplementation(() => capture);
  return lines;
};

beforeEach(() => {
  for (const k of EMAIL_KEYS) saved[k] = env[k];
  env.EMAIL_PROVIDER = "ses";
  env.EMAIL_FROM = "invitations@mail.example.com";
  env.SIGNUP_ALERT_EMAIL = "admin@portalsai.io";
  sent = [];
  findBySlug.mockReset();
  findBySlug.mockResolvedValue({ displayName: "Standard" });
  MailerService.setTransportForTests(transport());
});

afterEach(() => {
  for (const k of EMAIL_KEYS) env[k] = saved[k];
  MailerService.setTransportForTests(undefined);
  jest.restoreAllMocks();
});

describe("SignupAlertService.notify", () => {
  it("sends one alert to the configured recipient, with the tier's name", async () => {
    await SignupAlertService.notify({ user: USER, organization: ORG });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "signup_alert",
      to: "admin@portalsai.io",
      subject: "New sign-up: Sam Rivera",
    });
    expect(sent[0].text).toContain("Standard");
    expect(findBySlug).toHaveBeenCalledWith("standard");
  });

  it("falls back to the tier's slug when the tier can't be found", async () => {
    findBySlug.mockResolvedValue(undefined);
    await SignupAlertService.notify({ user: USER, organization: ORG });
    expect(sent[0].text).toContain("standard");
  });

  it("sends nothing when no recipient is set", async () => {
    for (const v of [undefined, "", "none"]) {
      env.SIGNUP_ALERT_EMAIL = v;
      await SignupAlertService.notify({ user: USER, organization: ORG });
    }
    expect(sent).toHaveLength(0);
  });

  it("sends nothing when email is off, even with a recipient", async () => {
    MailerService.setTransportForTests(null);
    env.EMAIL_PROVIDER = "off";
    await SignupAlertService.notify({ user: USER, organization: ORG });
    expect(sent).toHaveLength(0);
    expect(findBySlug).not.toHaveBeenCalled();
  });

  it("resolves on a failed send and logs the org id, not the owner", async () => {
    const lines = await captureLogs();
    MailerService.setTransportForTests(
      transport(async () => {
        throw Object.assign(new Error("rejected sam@example.com"), {
          name: "MessageRejected",
        });
      })
    );

    await expect(
      SignupAlertService.notify({ user: USER, organization: ORG })
    ).resolves.toBeUndefined();

    const all = lines.join("");
    expect(all).toContain("Sign-up alert failed");
    expect(all).toContain("org-1");
    expect(all).not.toContain("sam@example.com");
    expect(all).not.toContain("Sam Rivera");
  });

  it("resolves when anything else throws, and logs no personal data", async () => {
    const lines = await captureLogs();
    findBySlug.mockRejectedValue(new Error("db down for sam@example.com"));

    await expect(
      SignupAlertService.notify({ user: USER, organization: ORG })
    ).resolves.toBeUndefined();

    const all = lines.join("");
    expect(sent).toHaveLength(0);
    expect(all).toContain("Sign-up alert failed");
    expect(all).toContain("org-1");
    expect(all).not.toContain("sam@example.com");
  });
});
