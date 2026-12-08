import { BUILTIN_ENVIRONMENTS } from "@portalai/cli-env";

import { CATALOG, lookupKey, pathFor, mask } from "../catalog.js";

const appDev = BUILTIN_ENVIRONMENTS["app-dev"];

describe("CATALOG (pin — mirrors api-cli.sh:77-98 + the #194 CLI client id)", () => {
  it("carries the exact managed keys", () => {
    const byKind = (k: string) =>
      CATALOG.filter((e) => e.kind === k)
        .map((e) => e.key)
        .sort();
    expect(byKind("secret")).toEqual([
      "ANTHROPIC_API_KEY",
      "DATABASE_URL",
      "DEMO_TOOLPACK_SIGNING_SECRETS", // #510 shared demo webhook toolpack allow-list
      "ENCRYPTION_KEY",
      "GEOCODING_API_KEY", // #315 Mapbox; added to the catalog by #382
      "GITHUB_DISPATCH_TOKEN", // #311 API-side site-rebuild dispatch
      "GOOGLE_OAUTH_CLIENT_SECRET",
      "MICROSOFT_OAUTH_CLIENT_SECRET",
      "OAUTH_STATE_SECRET",
      "QA_AUTH0_PASSWORD", // #489 deployed-env QA identity (e2e)
      "QA_AUTH0_PASSWORD_ADMIN", // #489 QA admin
      "QA_AUTH0_PASSWORD_MEMBER", // #489 QA member
      "QA_AUTH0_USERNAME", // #489
      "QA_AUTH0_USERNAME_ADMIN", // #489
      "QA_AUTH0_USERNAME_MEMBER", // #489
      "QA_ORG_ID", // #489 the org every QA identity must belong to
      "STRIPE_SECRET_KEY", // #218 tier apply
      "STRIPE_WEBHOOK_SECRET", // #239 webhook signature verification
      "TAVILY_API_KEY",
    ]);
    expect(byKind("ssm")).toEqual([
      "ADMIN_EMAIL", // #369 legal/DMARC contact
      "AUTH0_AUDIENCE",
      "AUTH0_CLI_CLIENT_ID", // provisioned by #194; the bash predates it
      "AUTH0_DOMAIN",
      "CORS_ORIGIN",
      "DEMO_TOOLPACK_URL", // #509 shared demo custom-toolpack base URL
      "EMAIL_FROM", // #1184 switches CLI-sent invitation email on
      "GOOGLE_CLOUD_PROJECT_NUMBER", // #580 runtime connector-config
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_PICKER_API_KEY", // #580 runtime connector-config
      "MICROSOFT_OAUTH_CLIENT_ID",
      "MICROSOFT_OAUTH_TENANT",
      "SALES_EMAIL", // #311 public site-config contact
      "SECURITY_EMAIL", // #613 security.txt + /security/ disclosure contact
      "SES_CONFIGURATION_SET", // #1184 bounce statuses for CLI-sent email
      "SIGNUP_ALERT_EMAIL", // #1230 sign-up alert recipient (none = off)
      "SSO_ENTERPRISE_CONNECTIONS", // #916 invite-gated Auth0 connections
      "SUPPORT_EMAIL", // #311 public site-config contact
      "SYSTEM_ID",
      "WEB_APP_URL", // #1184 invite links from the CLI
    ]);
    // every SSM entry declares a type
    for (const e of CATALOG.filter((e) => e.kind === "ssm")) {
      expect(e.ssmType).toBe("String");
    }
  });

  it("lookupKey resolves and typed-throws on unknown", () => {
    expect(lookupKey("DATABASE_URL")).toMatchObject({
      kind: "secret",
      name: "database-url",
    });
    expect(() => lookupKey("NOPE")).toThrow(/vars describe/);
    try {
      lookupKey("NOPE");
    } catch (e) {
      expect((e as { code: string }).code).toBe("ENV_NOT_CONFIGURED");
    }
  });

  it("the #489 QA identity resolves under each env's secrets prefix", () => {
    const prod = BUILTIN_ENVIRONMENTS["prod"];
    expect(pathFor(appDev, lookupKey("QA_AUTH0_PASSWORD"))).toBe(
      "portalai/dev/qa-auth0-password"
    );
    expect(pathFor(prod, lookupKey("QA_AUTH0_USERNAME"))).toBe(
      "portalai/prod/qa-auth0-username"
    );
    expect(pathFor(prod, lookupKey("QA_ORG_ID"))).toBe(
      "portalai/prod/qa-org-id"
    );
    expect(pathFor(appDev, lookupKey("QA_AUTH0_PASSWORD_ADMIN"))).toBe(
      "portalai/dev/qa-auth0-password-admin"
    );
    expect(pathFor(prod, lookupKey("QA_AUTH0_USERNAME_MEMBER"))).toBe(
      "portalai/prod/qa-auth0-username-member"
    );
  });

  it("pathFor uses the env's AWS prefixes", () => {
    expect(pathFor(appDev, lookupKey("DATABASE_URL"))).toBe(
      "portalai/dev/database-url"
    );
    expect(pathFor(appDev, lookupKey("AUTH0_DOMAIN"))).toBe(
      "/portalai/dev/auth0-domain"
    );
  });

  // #311: the marketing-site contact keys — SSM (plain config, not secret),
  // marked siteConfig so the post-write rebuild hook (slice 4) can key on it.
  it("SUPPORT_EMAIL / SALES_EMAIL are siteConfig-marked SSM entries (#311)", () => {
    expect(lookupKey("SUPPORT_EMAIL")).toMatchObject({
      kind: "ssm",
      name: "support-email",
      siteConfig: true,
    });
    expect(lookupKey("SALES_EMAIL")).toMatchObject({
      kind: "ssm",
      name: "sales-email",
      siteConfig: true,
    });
    expect(pathFor(appDev, lookupKey("SUPPORT_EMAIL"))).toBe(
      "/portalai/dev/support-email"
    );
    expect(pathFor(appDev, lookupKey("SALES_EMAIL"))).toBe(
      "/portalai/dev/sales-email"
    );
    // No other entry is siteConfig-marked (the hook must not over-fire).
    expect(CATALOG.filter((e) => e.siteConfig).map((e) => e.key)).toEqual([
      "SUPPORT_EMAIL",
      "SALES_EMAIL",
      "ADMIN_EMAIL",
      "SECURITY_EMAIL",
    ]);
  });

  // #369: the legal / data-controller address. It renders on the site's terms
  // and privacy pages and is the DMARC `rua=` destination, so it is business
  // config on the same footing as the other two — same key set in every
  // environment, differing only in value (qa@ outside prod).
  it("ADMIN_EMAIL is a siteConfig-marked SSM entry (#369)", () => {
    expect(lookupKey("ADMIN_EMAIL")).toMatchObject({
      kind: "ssm",
      name: "admin-email",
      ssmType: "String",
      siteConfig: true,
    });
    expect(pathFor(appDev, lookupKey("ADMIN_EMAIL"))).toBe(
      "/portalai/dev/admin-email"
    );
  });

  // #613: the security-disclosure contact, published in security.txt and on
  // the site's /security/ page — business config like the other three.
  it("SECURITY_EMAIL is a siteConfig-marked SSM entry (#613)", () => {
    expect(lookupKey("SECURITY_EMAIL")).toMatchObject({
      kind: "ssm",
      name: "security-email",
      ssmType: "String",
      siteConfig: true,
    });
    expect(pathFor(appDev, lookupKey("SECURITY_EMAIL"))).toBe(
      "/portalai/dev/security-email"
    );
  });

  it("STRIPE_WEBHOOK_SECRET is a Secrets Manager entry (#239)", () => {
    expect(lookupKey("STRIPE_WEBHOOK_SECRET")).toMatchObject({
      kind: "secret",
      name: "stripe-webhook-secret",
    });
    expect(pathFor(appDev, lookupKey("STRIPE_WEBHOOK_SECRET"))).toBe(
      "portalai/dev/stripe-webhook-secret"
    );
  });
});

describe("mask (verbatim bash rules)", () => {
  it("empty → (empty); short → ********; long → first4…last2 (len=N)", () => {
    expect(mask("")).toBe("(empty)");
    expect(mask("12345678")).toBe("********");
    expect(mask("tvly-abcdefgh1234")).toBe("tvly…34 (len=17)");
  });
});
