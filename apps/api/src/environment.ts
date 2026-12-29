export const environment = {
  NODE_ENV: process.env.NODE_ENV || "development",
  BUILD_VERSION: process.env.BUILD_VERSION || "dev",
  BUILD_SHA: process.env.BUILD_SHA || "local",
  PORT: process.env.PORT,
  CORS_ORIGIN: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(",")
    : [],
  AUTH0_AUDIENCE: process.env.AUTH0_AUDIENCE,
  AUTH0_DOMAIN: process.env.AUTH0_DOMAIN,
  // Deploy-mode seam (#579): `saas` (default, multi-tenant + central) or
  // `residency` (single-tenant, self-contained in the customer's cloud).
  // Validated by the boot guard in config/deploy-mode.ts; unset ⇒ saas. The
  // mode's union type lives in config/deploy-mode.ts (parseDeployMode).
  DEPLOY_MODE: process.env.DEPLOY_MODE ?? "saas",
  // What a residency install's own AI account is called (shared with the
  // web's runtime config). #1181: an org's provider account can't take it.
  AI_PLATFORM_ACCOUNT_NAME: process.env.AI_PLATFORM_ACCOUNT_NAME,
  // Enterprise SSO (#577) — saas-mode enterprise federation. SSO_ISSUERS: a
  // JSON array of { issuer, audience, alg? }; unset ⇒ derived from AUTH0_DOMAIN
  // + AUTH0_AUDIENCE (the SaaS default). SSO_ENTERPRISE_CONNECTIONS (#916): a
  // JSON array of { connection, domains } — Auth0 enterprise connections
  // whose logins are invite-gated (matched against the token's `sub`) and the
  // email domains "Sign in with SSO" routes to them; unset, blank or `none` ⇒
  // off. Parsed (and validated at boot) by SsoConfig.
  SSO_ISSUERS: process.env.SSO_ISSUERS,
  SSO_ENTERPRISE_CONNECTIONS: process.env.SSO_ENTERPRISE_CONNECTIONS,
  // #1276: the install's active connector types, a comma-separated list of
  // connector slugs; unset ⇒ all of them. Parsed (and validated at boot and
  // by the seed) by ConnectorTypesConfig.
  CONNECTOR_TYPES: process.env.CONNECTOR_TYPES,
  // Residency identity (#579) — the customer's own OIDC issuer URL + token
  // audience, used instead of AUTH0_* when DEPLOY_MODE=residency. Empty in
  // saas; the boot guard (config/deploy-mode.ts) requires both when residency.
  OIDC_ISSUER: process.env.OIDC_ISSUER ?? "",
  OIDC_AUDIENCE: process.env.OIDC_AUDIENCE ?? "",
  LOG_LEVEL: (process.env.LOG_LEVEL || "info") as
    | "trace"
    | "debug"
    | "info"
    | "warn"
    | "error"
    | "fatal",
  LOG_FORMAT: (process.env.LOG_FORMAT || "pretty") as "pretty" | "json",
  DATABASE_URL: process.env.DATABASE_URL || "",
  // #660: optional, migrations only. A privileged user (superuser or
  // CREATEROLE) that `db-migrate` / `db:upgrade` use only to provision the
  // SQL reader role for the app user. Schema migrations still run as
  // DATABASE_URL, so the app user owns the tables.
  MIGRATE_DATABASE_URL: process.env.MIGRATE_DATABASE_URL || undefined,
  // #660: optional password for MIGRATE_DATABASE_URL, passed to the driver
  // rather than embedded in the URL (so it needs no URL-encoding).
  MIGRATE_DATABASE_PASSWORD: process.env.MIGRATE_DATABASE_PASSWORD || undefined,
  // #500: ARN of the RDS-managed master secret (rds!…). Set in AWS envs via
  // CFN ImportValue; absent locally — then the pool uses only the URL's
  // embedded password and the AWS SDK is never touched.
  DB_MASTER_SECRET_ARN: process.env.DB_MASTER_SECRET_ARN,
  // #500: password-resolver cache TTL override (ms). Default 5 minutes —
  // also the worst-case window of new-connection failures after a rotation.
  DB_PASSWORD_CACHE_TTL_MS: process.env.DB_PASSWORD_CACHE_TTL_MS
    ? Number(process.env.DB_PASSWORD_CACHE_TTL_MS)
    : undefined,
  // #660: the NOLOGIN role agent SQL runs under (`SET LOCAL ROLE`). Created
  // by migration 0118; the SQL tools refuse to run when it isn't usable.
  PORTAL_SQL_READER_ROLE:
    process.env.PORTAL_SQL_READER_ROLE || "portalai_sql_reader",
  // ── Stripe subscription billing (#176). Per-env keys — test mode
  //    everywhere except prod. Absent keys ⇒ billing endpoints 503 and the
  //    webhook 503s (Stripe retries until configured); the app boots fine.
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  // ── AWS Marketplace entitlement rail (#568). Set on a residency/marketplace
  //    install; unset ⇒ the marketplace webhook 404s and no entitlement is
  //    resolved (the SaaS Stripe rail is unaffected). The AWS Marketplace
  //    Entitlement Service is only available in us-east-1.
  AWS_MARKETPLACE_PRODUCT_CODE: process.env.AWS_MARKETPLACE_PRODUCT_CODE || "",
  AWS_MARKETPLACE_REGION: process.env.AWS_MARKETPLACE_REGION || "us-east-1",
  // #217: Stripe Tax on checkout — default ON (go-live posture). An
  // unconfigured sandbox opts out EXPLICITLY with "false" (a conscious,
  // visible downgrade); requires the account's origin address + default
  // tax_behavior in the Dashboard (see .env.example).
  STRIPE_AUTOMATIC_TAX: process.env.STRIPE_AUTOMATIC_TAX !== "false",
  // System-actor id used as createdBy/updatedBy for platform-initiated writes
  SYSTEM_ID: process.env.SYSTEM_ID,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  // Optional base-URL override for the Anthropic client (#567) — a proxy /
  // self-hosted gateway seam for off-AWS / residency installs. Unset ("") ⇒
  // the SDK default (https://api.anthropic.com/v1); behavior unchanged.
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || "",
  // AI model catalog (#1176, config/ai-catalog.config.ts): JSON arrays /
  // objects; unset, empty or "none" ⇒ the built-in default. Connection
  // secrets are read from the env var each connection names, never inlined.
  AI_CONNECTIONS: process.env.AI_CONNECTIONS,
  AI_MODEL_CATALOG: process.env.AI_MODEL_CATALOG,
  AI_BYO_POLICY: process.env.AI_BYO_POLICY,
  // AI model role overrides (#1172): one per role, naming a catalog id.
  // Read raw, with no default, so an
  // empty value reaches the boot guard and refuses to start instead of
  // quietly falling back. Unset ⇒ the role's default model.
  AI_MODEL_AGENT: process.env.AI_MODEL_AGENT,
  AI_MODEL_CHART_CODEGEN: process.env.AI_MODEL_CHART_CODEGEN,
  AI_MODEL_SPREADSHEET_INTERPRET: process.env.AI_MODEL_SPREADSHEET_INTERPRET,
  AI_MODEL_API_FIELD_CLASSIFIER: process.env.AI_MODEL_API_FIELD_CLASSIFIER,
  AI_MODEL_API_TRANSFORM_SUGGESTER:
    process.env.AI_MODEL_API_TRANSFORM_SUGGESTER,
  AI_MODEL_VIEW_FILTER_SUGGESTER: process.env.AI_MODEL_VIEW_FILTER_SUGGESTER,
  // #1226: "off" stops every role asking the provider to cache prompts.
  AI_PROMPT_CACHING: process.env.AI_PROMPT_CACHING,
  TAVILY_API_KEY: process.env.TAVILY_API_KEY,
  GEOCODING_API_KEY: process.env.GEOCODING_API_KEY,
  // Encryption key for securing sensitive data at rest (base64-encoded, 32 bytes)
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
  // #1181: the key ring. ENCRYPTION_KEY is the current key at this version
  // (default 1); older keys stay readable from ENCRYPTION_KEYS_PREVIOUS, JSON
  // {"<version>": "<base64 key>"}, so ENCRYPTION_KEY can rotate.
  ENCRYPTION_KEY_VERSION: process.env.ENCRYPTION_KEY_VERSION,
  ENCRYPTION_KEYS_PREVIOUS: process.env.ENCRYPTION_KEYS_PREVIOUS,
  // ── Toolpack outbound webhook hardening (phase 6)
  // Maximum size of a runtime response body before the call aborts.
  // Schema/metadata cap stays at 256 KB (declared inline in
  // toolpack-registration.service.ts); runtime bodies can carry
  // larger results so default is 1 MB.
  TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES: parseInt(
    process.env.TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES || String(1024 * 1024),
    10
  ),
  // The portal's externally-reachable API base, handed to webhook tools in
  // the `streaming` pull-on-read grant so a third-party runtime can call back
  // to `GET /api/webhook/handle/:id` (#124). Defaults to the local dev API.
  PUBLIC_API_BASE_URL:
    process.env.PUBLIC_API_BASE_URL || "http://localhost:3001",
  // The web app's externally-reachable base, used to build shareable invite
  // links (#584). Defaults to the local dev web app.
  WEB_APP_URL: process.env.WEB_APP_URL || "http://localhost:3000",
  // How long an org invitation stays acceptable before it expires (#584).
  INVITATION_TTL_DAYS: parseInt(process.env.INVITATION_TTL_DAYS || "7", 10),
  // ── Email (#1184). Raw values: `config/email.config.ts` parses and
  //    validates them, and the boot guard refuses a bad combination.
  //    Unset EMAIL_PROVIDER means email is off: invitations are shared by
  //    copying their link, as before.
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  EMAIL_FROM: process.env.EMAIL_FROM,
  EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME,
  // SES (EMAIL_PROVIDER=ses): credentials come from the SDK's default chain,
  // never from here. The configuration set routes bounce/complaint events to
  // SNS, and the topic ARN is the only one the SES webhook accepts.
  SES_REGION: process.env.SES_REGION,
  SES_CONFIGURATION_SET: process.env.SES_CONFIGURATION_SET,
  SES_EVENTS_TOPIC_ARN: process.env.SES_EVENTS_TOPIC_ARN,
  // SMTP relay (EMAIL_PROVIDER=smtp): the operator's own host.
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: process.env.SMTP_PORT,
  SMTP_SECURITY: process.env.SMTP_SECURITY,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASSWORD: process.env.SMTP_PASSWORD,
  SMTP_TLS_REJECT_UNAUTHORIZED: process.env.SMTP_TLS_REJECT_UNAUTHORIZED,
  // Invitation emails one organization may send in a rolling 24 hours.
  INVITATION_EMAIL_DAILY_LIMIT: process.env.INVITATION_EMAIL_DAILY_LIMIT,
  // #1230: the one address told about each self-serve sign-up that creates a
  // new organization. Unset, empty or `none` means no alert.
  SIGNUP_ALERT_EMAIL: process.env.SIGNUP_ALERT_EMAIL,
  // Emergency rollback flags. Both default false. Flip via env to
  // disable without redeploying: SSRF agent stops resolving+filtering
  // outbound IPs; signing stops appending HMAC headers. The static
  // URL refinement at registration is unaffected by either flag.
  // OUTBOUND_ALLOWED_PRIVATE_HOSTS (#1275): the private hosts and ranges,
  // with ports, that org-supplied URLs (toolpacks and REST connections) may
  // reach through the outbound guard. Parsed at boot by
  // config/outbound-allowlist.config.ts; unset refuses them all.
  OUTBOUND_ALLOWED_PRIVATE_HOSTS: process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS,
  TOOLPACK_DISABLE_SIGNING: process.env.TOOLPACK_DISABLE_SIGNING === "true",
  // ── Google OAuth
  //    Per-env Google OAuth2 client used by the google-sheets connector.
  //    OAUTH_STATE_SECRET is a separate HMAC key used only to sign the
  //    short-lived `state` token that binds the OAuth callback to its
  //    requester — distinct from ENCRYPTION_KEY (signing ≠ encryption).
  GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID || "",
  GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
  GOOGLE_OAUTH_REDIRECT_URI: process.env.GOOGLE_OAUTH_REDIRECT_URI || "",
  // Public Google browser identifiers served at runtime by
  // GET /api/connector-config (#580) so a prebuilt image can carry a
  // self-hosted install's own config. Non-secret (the Picker browser API key
  // is restricted in GCP by referrer + API, not by secrecy); the OAuth client
  // secret above is never served. Previously baked into the web bundle as
  // VITE_GOOGLE_PICKER_API_KEY / VITE_GOOGLE_CLOUD_PROJECT_NUMBER.
  GOOGLE_PICKER_API_KEY: process.env.GOOGLE_PICKER_API_KEY || "",
  GOOGLE_CLOUD_PROJECT_NUMBER: process.env.GOOGLE_CLOUD_PROJECT_NUMBER || "",
  OAUTH_STATE_SECRET: process.env.OAUTH_STATE_SECRET || "",
  // ── Microsoft OAuth
  //    Per-env Microsoft identity-platform v2.0 client for the
  //    microsoft-excel connector. `MICROSOFT_OAUTH_TENANT` defaults to
  //    `common` (personal MSAs + work/school accounts); single-tenant
  //    deployments override with their tenant id.
  MICROSOFT_OAUTH_CLIENT_ID: process.env.MICROSOFT_OAUTH_CLIENT_ID || "",
  MICROSOFT_OAUTH_CLIENT_SECRET:
    process.env.MICROSOFT_OAUTH_CLIENT_SECRET || "",
  MICROSOFT_OAUTH_REDIRECT_URI: process.env.MICROSOFT_OAUTH_REDIRECT_URI || "",
  MICROSOFT_OAUTH_TENANT: process.env.MICROSOFT_OAUTH_TENANT || "common",
  // Redis configuration (BullMQ + Pub/Sub)
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6380",
  // PEM of a private CA for a `rediss://` REDIS_URL (#852). Optional: AWS
  //    ElastiCache certs chain to a public root Node already trusts.
  REDIS_TLS_CA: process.env.REDIS_TLS_CA || undefined,
  // ── Site-rebuild dispatch (#311). A fine-grained PAT scoped to this repo
  //    (Contents: read + repository dispatch) and the `owner/repo` it fires
  //    at. Unset ⇒ dispatch is a no-op: the nightly scheduled rebuild is the
  //    safety net, so a missing token degrades freshness, never correctness.
  GITHUB_DISPATCH_TOKEN: process.env.GITHUB_DISPATCH_TOKEN || "",
  GITHUB_DISPATCH_REPO:
    process.env.GITHUB_DISPATCH_REPO || "EnterpriseBT/portal-ai",
  // Per-IP fixed-window cap on the anonymous `/api/public` router. Generous
  // by design: the site fetches the snapshot ONCE per build, so anything
  // near this ceiling is a scraper, not a legitimate consumer.
  PUBLIC_SITE_RATE_LIMIT_PER_MIN: parseInt(
    process.env.PUBLIC_SITE_RATE_LIMIT_PER_MIN || "60",
    10
  ),
  // #916: per-IP cap on the anonymous "Sign in with SSO" discovery lookup,
  // tuned apart from site-config: it bounds probing which email domains have
  // SSO. Not lower than 60, since a whole office can sign in behind one NAT IP.
  PUBLIC_SSO_RATE_LIMIT_PER_MIN: parseInt(
    process.env.PUBLIC_SSO_RATE_LIMIT_PER_MIN || "60",
    10
  ),
  // #1285: per-IP cap on the anonymous CSP report endpoint, which bounds how
  // fast one client can write log lines. A browser batches a page's reports.
  PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN: parseInt(
    process.env.PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN || "60",
    10
  ),
  // Per-user fixed-window cap on the authenticated API (#574), keyed by the
  // Auth0 subject. Map tiles don't count here; they have their own bucket
  // below. Anything near the ceiling is a runaway client or abuse. Fail-open
  // on a Redis outage (see authenticated-rate-limit.middleware.ts).
  AUTH_API_RATE_LIMIT_PER_MIN: parseInt(
    process.env.AUTH_API_RATE_LIMIT_PER_MIN || "300",
    10
  ),
  // Per-user fixed-window cap on map tile requests (#705), separate from the
  // API bucket so panning a map never throttles the rest of the app. Generous
  // by design: a pan fans out 6-10 tiles, 304 revalidations count, a station
  // can show several maps, and a fixed window allows a 2x burst across a
  // minute boundary. The tile admission gate (#698) bounds the database
  // regardless, so too high costs nothing; too low pauses real maps.
  AUTH_TILE_RATE_LIMIT_PER_MIN: parseInt(
    process.env.AUTH_TILE_RATE_LIMIT_PER_MIN || "1200",
    10
  ),
  // Per-user fixed-window cap on table pages past a result's saved rows
  // (#1267): each one re-runs the query, so it has its own bucket. Paging a
  // table by hand never comes near it; a client looping over pages does.
  AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN: parseInt(
    process.env.AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN || "120",
    10
  ),
  // Retention window for the tool-usage audit ledger (#179 D5): rows older
  // than this many months are hard-deleted by the daily maintenance purge.
  // 24 months ≫ any dispute window; widening it is an env change + restart.
  LEDGER_RETENTION_MONTHS: parseInt(
    process.env.LEDGER_RETENTION_MONTHS || "24",
    10
  ),
  // #575: how many trusted proxy hops sit in front of the API, so Express
  // resolves `req.ip` to the real client IP for the audit log's `sourceIp`.
  // Default 0 = trust nothing (local/dev: req.ip is the socket peer). Deployed
  // envs set this to the exact chain length (CloudFront + ALB) — NOT `true`,
  // which would let a client spoof its own audit-trail IP via X-Forwarded-For.
  TRUST_PROXY_HOPS: parseInt(process.env.TRUST_PROXY_HOPS || "0", 10),
  // #575: security audit-log retention. Rows older than this are hard-deleted
  // by the daily maintenance purge. 24 months ≥ a typical SOC 2 review cycle;
  // its own env (separate from the billing ledger) so the two tune apart.
  AUDIT_LOG_RETENTION_MONTHS: parseInt(
    process.env.AUDIT_LOG_RETENTION_MONTHS || "24",
    10
  ),
  // Retention windows for soft-deleted `entity_records` (#442). Two, split
  // by whether the row's parent `connector_entity` is itself deleted:
  //
  //  - ORPHAN: the parent is gone, so nothing can ever reference the row
  //    again (instance-delete also drops the whole `er__<id>` table). Short.
  //  - the default: the parent is live, so the row covers both the watermark
  //    reaper's tombstones and a user's direct delete. Long, because hand
  //    recovery from these is real — it is what the #439 investigation used.
  //
  // Neither is 0: a same-day purge would destroy the evidence trail for the
  // sync failures this epic exists to fix, and a week of disk costs nothing.
  // Deliberately env-level, not per-org — per-org retention is a surface.
  ENTITY_RECORD_RETENTION_DAYS: parseInt(
    process.env.ENTITY_RECORD_RETENTION_DAYS || "30",
    10
  ),
  ENTITY_RECORD_ORPHAN_RETENTION_DAYS: parseInt(
    process.env.ENTITY_RECORD_ORPHAN_RETENTION_DAYS || "7",
    10
  ),
  // #542: how long a still-existing message's dissolve coverage is kept.
  // Message-block maps are transient; an aged-out map serves raw on re-view.
  // (Message deletion cleans coverage immediately via FK cascade — this is the
  // age window for messages that survive.)
  MESSAGE_DISSOLVE_RETENTION_DAYS: parseInt(
    process.env.MESSAGE_DISSOLVE_RETENTION_DAYS || "30",
    10
  ),
  // #643: how long a per-scope dissolve is kept after its last serve. The
  // per-user view-scoping makes the dissolve cache content-addressed by scope
  // (× distinct curated-view entitlements), so entitlement churn leaves orphan
  // scopes behind; the reap drops any scope not served within this window,
  // never the most-recently-served scope of a live (owner, column, band) — so
  // an active pin always keeps at least its current scope.
  DISSOLVE_SCOPE_TTL_MS: parseInt(
    process.env.DISSOLVE_SCOPE_TTL_MS || String(30 * 24 * 60 * 60 * 1000),
    10
  ),
  // Trigram indexes the hourly wide-table search-index sweep may build (or
  // rebuild) per run (#649). Bounds how long one run holds the maintenance
  // worker; the rest wait for the next hour. 0 builds nothing (indexes on
  // retired columns are still dropped).
  WIDE_TABLE_SEARCH_INDEX_SWEEP_MAX_BUILDS: parseInt(
    process.env.WIDE_TABLE_SEARCH_INDEX_SWEEP_MAX_BUILDS || "25",
    10
  ),
  // Stranded-job reconciliation (#391). A non-terminal job whose BullMQ
  // entry is gone AND whose last write is older than the threshold is
  // presumed dead and marked failed by the sweep; the sweep runs at boot
  // and every interval tick. Threshold must exceed the longest legitimate
  // quiet period between progress writes (minutes on a 400K sync batch).
  JOB_STRANDED_THRESHOLD_MS: parseInt(
    process.env.JOB_STRANDED_THRESHOLD_MS || String(15 * 60 * 1000),
    10
  ),
  JOB_STRANDED_SWEEP_INTERVAL_MS: parseInt(
    process.env.JOB_STRANDED_SWEEP_INTERVAL_MS || String(5 * 60 * 1000),
    10
  ),
  // How many bulk-class jobs (bulk transform, geocode, action) one API
  // process runs at once, on the worker of their own (#1459). The pipeline
  // worker (syncs, imports, queries, system jobs) stays at 2. `Number`, not
  // `parseInt`, so "1.5" or a typo reaches the boot guard and refuses.
  JOBS_BULK_WORKER_CONCURRENCY: Number(
    process.env.JOBS_BULK_WORKER_CONCURRENCY || "2"
  ),
  // How many jobs one organization may run at once under each cap key,
  // across every API process (#1459): bulk writes, agent queries, and the
  // pipeline (syncs, imports, system jobs). A job over its cap waits in
  // BullMQ's delayed set and is re-checked every JOB_ORG_DEFER_MS. Prod sets
  // the pipeline cap to 2 (backend stack parameter JobsPerOrgCapPipeline).
  JOBS_PER_ORG_CAP_BULK: Number(process.env.JOBS_PER_ORG_CAP_BULK || "1"),
  // Queries default to 3: an escalated query is awaited inside the agent's
  // turn, so one organization's queries shouldn't queue one at a time.
  JOBS_PER_ORG_CAP_QUERY: Number(process.env.JOBS_PER_ORG_CAP_QUERY || "3"),
  JOBS_PER_ORG_CAP_PIPELINE: Number(
    process.env.JOBS_PER_ORG_CAP_PIPELINE || "1"
  ),
  JOB_ORG_DEFER_MS: Number(process.env.JOB_ORG_DEFER_MS || "5000"),
  // How long a re-delivered layout_plan_commit pass waits for the instance
  // sync lock before giving the attempt back to BullMQ (#461). Must exceed
  // any plausible commit duration — a timeout here means the holder is
  // presumed dead but its session has not dropped.
  LAYOUT_PLAN_COMMIT_LOCK_WAIT_MS: parseInt(
    process.env.LAYOUT_PLAN_COMMIT_LOCK_WAIT_MS || String(15 * 60 * 1000),
    10
  ),
  // Body-parser cap for `express.json()`. Post-streaming-cutover, no
  // legitimate request body exceeds a few MB (layout plans + region hints).
  REQUEST_JSON_LIMIT_BYTES: parseInt(
    process.env.REQUEST_JSON_LIMIT_BYTES || String(4 * 1024 * 1024),
    10
  ),
  // ── S3 streaming upload pipeline
  UPLOAD_S3_BUCKET: process.env.UPLOAD_S3_BUCKET || "",
  UPLOAD_S3_REGION: process.env.UPLOAD_S3_REGION || "us-east-1",
  UPLOAD_S3_PREFIX: process.env.UPLOAD_S3_PREFIX || "uploads",
  // Portability seams (#567) — point object storage at an S3-compatible
  // endpoint (MinIO / Ceph / R2). Both unset ⇒ today's AWS-S3 behavior.
  // Credentials still resolve through the AWS SDK credential chain
  // (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY), never read here.
  UPLOAD_S3_ENDPOINT: process.env.UPLOAD_S3_ENDPOINT || "",
  UPLOAD_S3_FORCE_PATH_STYLE: process.env.UPLOAD_S3_FORCE_PATH_STYLE === "true",
  UPLOAD_S3_PRESIGN_EXPIRY_SEC: parseInt(
    process.env.UPLOAD_S3_PRESIGN_EXPIRY_SEC || "1800",
    10
  ),
  UPLOAD_MAX_FILES_PER_SESSION: parseInt(
    process.env.UPLOAD_MAX_FILES_PER_SESSION || "25",
    10
  ),
  UPLOAD_MAX_FILE_SIZE_BYTES: parseInt(
    process.env.UPLOAD_MAX_FILE_SIZE_BYTES || String(250 * 1024 * 1024),
    10
  ),
  // Per-sheet cell-count threshold: sheets under it ship inline in the parse
  // response, over it fall back to the lazy slice endpoint.
  FILE_UPLOAD_INLINE_CELLS_MAX: parseInt(
    process.env.FILE_UPLOAD_INLINE_CELLS_MAX || String(1_000_000),
    10
  ),
  // Per-request rectangle cap for GET /api/file-uploads/sheet-slice so a
  // runaway client can't pull the whole sheet in one call.
  FILE_UPLOAD_SLICE_CELLS_MAX: parseInt(
    process.env.FILE_UPLOAD_SLICE_CELLS_MAX || String(50_000),
    10
  ),
  // Redis TTL (seconds) for the parsed-workbook cache keyed by uploadSessionId.
  FILE_UPLOAD_CACHE_TTL_SEC: parseInt(
    process.env.FILE_UPLOAD_CACHE_TTL_SEC || String(60 * 60),
    10
  ),
  // Row-chunk granularity for the streaming workbook cache used by the
  // file-upload pipeline. Each
  // chunk is a single Redis key — too small and we MGET dozens of keys per
  // slice; too large and parse buffers get fat. 1000 rows balances these for
  // typical CSV row widths.
  FILE_UPLOAD_CACHE_ROWS_PER_CHUNK: parseInt(
    process.env.FILE_UPLOAD_CACHE_ROWS_PER_CHUNK || "1000",
    10
  ),
  UPLOAD_ALLOWED_EXTENSIONS: (
    process.env.UPLOAD_ALLOWED_EXTENSIONS || ".csv,.tsv,.xlsx,.xls"
  )
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  // ── sql_query job-tier escalation trigger (#130 E1b).
  //    The hybrid trigger EXPLAINs a
  //    validated sql_query before running it; when PG's estimated total
  //    plan cost crosses this threshold the runtime escalates the read to
  //    the 120s off-thread job tier up front (cost-ack reject), skipping the
  //    wasted synchronous attempt. The 30s statement_timeout is the backstop
  //    for under-estimates. PG's cost unit is arbitrary (≈ seq-page reads +
  //    per-tuple CPU), so this default is a starting point to tune against
  //    real traffic — env-overridable without a redeploy.
  SQL_QUERY_JOB_COST_THRESHOLD: parseInt(
    process.env.SQL_QUERY_JOB_COST_THRESHOLD || String(1_000_000),
    10
  ),
};
