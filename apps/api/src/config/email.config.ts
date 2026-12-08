/**
 * Email capability config (#1184): which provider sends, and the boot guard
 * that refuses a misconfigured one.
 *
 * `EMAIL_PROVIDER` is `ses` (Amazon SES over its HTTPS API, credentials from
 * the SDK's default chain), `smtp` (the operator's own relay) or `off`, the
 * default when unset. Any provider may run on any deploy mode: a residency
 * operator on their own AWS account can use SES too.
 *
 * `resolveEmailConfig` is pure and collects every problem before throwing, the
 * same shape as `assertDeployModeConsistency`. `assertEmailConfig` adds the
 * SMTP connect-and-auth check, so bad relay credentials refuse the boot
 * rather than fail at the first invitation.
 */

import { environment } from "../environment.js";

export const EMAIL_PROVIDERS = ["ses", "smtp", "off"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

export const SMTP_SECURITY_MODES = ["tls", "starttls"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY_MODES)[number];

export const DEFAULT_EMAIL_FROM_NAME = "Portals AI";
export const DEFAULT_INVITATION_EMAIL_DAILY_LIMIT = 100;

/** Thrown when the email settings can't run. Lists every problem. */
export class EmailConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailConfigError";
  }
}

/** The subset of env the email config reads: injectable so tests need no reload. */
export interface EmailEnv {
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  SES_REGION?: string;
  SES_CONFIGURATION_SET?: string;
  SES_EVENTS_TOPIC_ARN?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_SECURITY?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_TLS_REJECT_UNAUTHORIZED?: string;
  INVITATION_EMAIL_DAILY_LIMIT?: string;
  SIGNUP_ALERT_EMAIL?: string;
}

export interface EmailSender {
  /** The bare address, e.g. `invitations@mail.portalsai.io`. */
  address: string;
  /** Printable ASCII display name, e.g. `Portals AI`. */
  name: string;
}

export interface SesSettings {
  region?: string;
  configurationSet?: string;
}

export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  auth?: { user: string; password: string };
  tlsRejectUnauthorized: boolean;
}

/**
 * `signupAlertTo` (#1230): the one address told about each self-serve sign-up
 * that provisions a new organization, or null for no alert. Always null while
 * email is off.
 */
export type EmailConfig =
  | { provider: "off"; invitationDailyLimit: number; signupAlertTo: null }
  | {
      provider: "ses";
      from: EmailSender;
      ses: SesSettings;
      invitationDailyLimit: number;
      signupAlertTo: string | null;
    }
  | {
      provider: "smtp";
      from: EmailSender;
      smtp: SmtpSettings;
      invitationDailyLimit: number;
      signupAlertTo: string | null;
    };

export interface ResolvedEmailConfig {
  config: EmailConfig;
  /** Not fatal: settings that do nothing under the chosen provider. */
  warnings: string[];
}

const present = (v: string | undefined): v is string =>
  v !== undefined && v.trim() !== "";

// One address, no display part, no whitespace: the display name is separate.
const ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;
// A display name goes in a header: printable ASCII without quote or backslash,
// so it never needs encoding or escaping and can't break the header.
const DISPLAY_NAME = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

/** The longest address SMTP allows (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/**
 * `SIGNUP_ALERT_EMAIL` (#1230): unset, empty or `none` is off. `none` exists
 * because the SaaS task reads it from SSM, which can't hold an empty value
 * and won't start the task without the parameter.
 */
function signupAlertSetting(env: EmailEnv): string | null {
  const raw = (env.SIGNUP_ALERT_EMAIL ?? "").trim();
  return raw === "" || raw.toLowerCase() === "none" ? null : raw;
}

const STRAY_KEYS: (keyof EmailEnv)[] = [
  "EMAIL_FROM",
  "SES_CONFIGURATION_SET",
  "SES_EVENTS_TOPIC_ARN",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
];

/**
 * Parse and validate the email settings. Throws `EmailConfigError` naming
 * every problem; never echoes `SMTP_PASSWORD`.
 */
export function resolveEmailConfig(
  env: EmailEnv = environment
): ResolvedEmailConfig {
  const problems: string[] = [];
  const warnings: string[] = [];

  const rawProvider = (env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
  const provider: EmailProvider | null =
    rawProvider === ""
      ? "off"
      : (EMAIL_PROVIDERS as readonly string[]).includes(rawProvider)
        ? (rawProvider as EmailProvider)
        : null;
  if (provider === null) {
    problems.push(
      `EMAIL_PROVIDER "${env.EMAIL_PROVIDER}" is not one of: ${EMAIL_PROVIDERS.join(", ")}`
    );
  }

  let invitationDailyLimit = DEFAULT_INVITATION_EMAIL_DAILY_LIMIT;
  if (present(env.INVITATION_EMAIL_DAILY_LIMIT)) {
    const n = Number(env.INVITATION_EMAIL_DAILY_LIMIT);
    if (!Number.isInteger(n) || n < 1) {
      problems.push(
        "INVITATION_EMAIL_DAILY_LIMIT must be a whole number of 1 or more"
      );
    } else {
      invitationDailyLimit = n;
    }
  }

  const signupAlert = signupAlertSetting(env);

  if (provider === "off" || provider === null) {
    if (provider === "off") {
      const stray = STRAY_KEYS.filter((k) => present(env[k]));
      if (signupAlert !== null) stray.push("SIGNUP_ALERT_EMAIL");
      if (stray.length > 0) {
        warnings.push(
          `Email is off (EMAIL_PROVIDER unset or "off"), so these settings do nothing: ${stray.join(", ")}`
        );
      }
    }
    if (problems.length > 0 || provider === null) {
      throw new EmailConfigError(
        `Email config is invalid:\n- ${problems.join("\n- ")}`
      );
    }
    return {
      config: { provider: "off", invitationDailyLimit, signupAlertTo: null },
      warnings,
    };
  }

  if (
    signupAlert !== null &&
    (!ADDRESS.test(signupAlert) || signupAlert.length > MAX_ADDRESS_LENGTH)
  ) {
    problems.push(
      "SIGNUP_ALERT_EMAIL must be a single email address, without a display name (or none)"
    );
  }

  // A sending provider: the From address is required.
  const address = (env.EMAIL_FROM ?? "").trim();
  if (!address) {
    problems.push(`EMAIL_FROM is required when EMAIL_PROVIDER=${provider}`);
  } else if (!ADDRESS.test(address)) {
    problems.push(
      "EMAIL_FROM must be a single email address, without a display name"
    );
  }
  const name = present(env.EMAIL_FROM_NAME)
    ? env.EMAIL_FROM_NAME.trim()
    : DEFAULT_EMAIL_FROM_NAME;
  if (!DISPLAY_NAME.test(name)) {
    problems.push(
      "EMAIL_FROM_NAME must be printable ASCII without quotes, backslashes or line breaks"
    );
  }
  const from: EmailSender = { address, name };

  if (provider === "ses") {
    const smtpSet = (
      ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"] as const
    ).filter((k) => present(env[k]));
    if (smtpSet.length > 0) {
      warnings.push(
        `EMAIL_PROVIDER=ses, so these settings do nothing: ${smtpSet.join(", ")}`
      );
    }
    if (problems.length > 0) {
      throw new EmailConfigError(
        `Email config is invalid:\n- ${problems.join("\n- ")}`
      );
    }
    return {
      config: {
        provider: "ses",
        from,
        ses: {
          region: present(env.SES_REGION) ? env.SES_REGION.trim() : undefined,
          configurationSet: present(env.SES_CONFIGURATION_SET)
            ? env.SES_CONFIGURATION_SET.trim()
            : undefined,
        },
        invitationDailyLimit,
        signupAlertTo: signupAlert,
      },
      warnings,
    };
  }

  // smtp
  const host = (env.SMTP_HOST ?? "").trim();
  if (!host) problems.push("SMTP_HOST is required when EMAIL_PROVIDER=smtp");
  const port = Number(env.SMTP_PORT);
  if (!present(env.SMTP_PORT)) {
    problems.push("SMTP_PORT is required when EMAIL_PROVIDER=smtp");
  } else if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push("SMTP_PORT must be a port number from 1 to 65535");
  }
  const rawSecurity =
    (env.SMTP_SECURITY ?? "starttls").trim().toLowerCase() || "starttls";
  if (!(SMTP_SECURITY_MODES as readonly string[]).includes(rawSecurity)) {
    problems.push(
      `SMTP_SECURITY must be one of: ${SMTP_SECURITY_MODES.join(", ")} (there is no plaintext mode)`
    );
  }
  const hasUser = present(env.SMTP_USER);
  const hasPassword = present(env.SMTP_PASSWORD);
  if (hasUser !== hasPassword) {
    problems.push(
      "SMTP_USER and SMTP_PASSWORD must be set together, or neither"
    );
  }
  const rawReject = (env.SMTP_TLS_REJECT_UNAUTHORIZED ?? "")
    .trim()
    .toLowerCase();
  if (rawReject !== "" && rawReject !== "true" && rawReject !== "false") {
    problems.push("SMTP_TLS_REJECT_UNAUTHORIZED must be true or false");
  }
  if (present(env.SES_CONFIGURATION_SET) || present(env.SES_EVENTS_TOPIC_ARN)) {
    warnings.push(
      "EMAIL_PROVIDER=smtp, so the SES settings do nothing (an SMTP relay reports sent or failed only)"
    );
  }

  if (problems.length > 0) {
    throw new EmailConfigError(
      `Email config is invalid:\n- ${problems.join("\n- ")}`
    );
  }
  return {
    config: {
      provider: "smtp",
      from,
      smtp: {
        host,
        port,
        security: rawSecurity as SmtpSecurity,
        auth: hasUser
          ? { user: env.SMTP_USER!.trim(), password: env.SMTP_PASSWORD! }
          : undefined,
        tlsRejectUnauthorized: rawReject !== "false",
      },
      invitationDailyLimit,
      signupAlertTo: signupAlert,
    },
    warnings,
  };
}

/** What the boot check needs to verify an SMTP relay. */
export interface EmailBootDeps {
  /** Connect and authenticate once; throws on failure. */
  verifySmtp: (smtp: SmtpSettings) => Promise<void>;
  /** Classify a verify failure without echoing it. */
  classify: (err: unknown) => string;
  sleep: (ms: number) => Promise<void>;
}

/** Backoff before each retry of the SMTP check: three retries, then fatal. */
export const SMTP_VERIFY_BACKOFF_MS = [1000, 2000, 4000] as const;

/**
 * The boot guard: validate the settings, then (for `smtp`) connect and
 * authenticate, retrying with backoff so a relay that is briefly down doesn't
 * crash-loop the API. Returns the warnings to log. The error names host:port
 * and a failure class, never the password or the relay's own message.
 */
export async function assertEmailConfig(
  deps: EmailBootDeps,
  env: EmailEnv = environment
): Promise<ResolvedEmailConfig> {
  const resolved = resolveEmailConfig(env);
  const { config } = resolved;
  if (config.provider !== "smtp") return resolved;

  let lastClass = "unknown";
  for (let attempt = 0; attempt <= SMTP_VERIFY_BACKOFF_MS.length; attempt++) {
    try {
      await deps.verifySmtp(config.smtp);
      return resolved;
    } catch (err) {
      lastClass = deps.classify(err);
      if (attempt < SMTP_VERIFY_BACKOFF_MS.length) {
        await deps.sleep(SMTP_VERIFY_BACKOFF_MS[attempt]);
      }
    }
  }
  throw new EmailConfigError(
    `Email config is invalid:\n- the SMTP relay at ${config.smtp.host}:${config.smtp.port} ` +
      `could not be reached or refused the credentials (${lastClass}) after ` +
      `${SMTP_VERIFY_BACKOFF_MS.length + 1} attempts`
  );
}
