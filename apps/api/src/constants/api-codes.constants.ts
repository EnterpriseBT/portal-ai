export enum ApiCode {
  // Profile
  PROFILE_MISSING_TOKEN = "PROFILE_MISSING_TOKEN",
  PROFILE_FETCH_FAILED = "PROFILE_FETCH_FAILED",
  PROFILE_INVALID_RESPONSE = "PROFILE_INVALID_RESPONSE",
  PROFILE_USER_NOT_FOUND = "PROFILE_USER_NOT_FOUND",
  // #1128: the release-notes acknowledgement
  PROFILE_INVALID_PAYLOAD = "PROFILE_INVALID_PAYLOAD",
  PROFILE_RELEASE_UNKNOWN = "PROFILE_RELEASE_UNKNOWN",
  PROFILE_RELEASE_ACK_FAILED = "PROFILE_RELEASE_ACK_FAILED",

  // Auth
  AUTH_UPSTREAM_ERROR = "AUTH_UPSTREAM_ERROR",
  /** Missing, malformed, or expired bearer token — the JWT middleware rejected
   *  the request. Maps `express-oauth2-jwt-bearer`'s UnauthorizedError /
   *  InvalidTokenError / InvalidRequestError. 401 (#216). */
  AUTH_UNAUTHORIZED = "AUTH_UNAUTHORIZED",
  /** Token is valid but lacks the required scope/permission — the JWT
   *  middleware's InsufficientScopeError. 403 (#216). */
  AUTH_FORBIDDEN = "AUTH_FORBIDDEN",

  // Enterprise SSO (#577)
  /** A well-formed token whose `iss` claim matches no configured SSO issuer —
   *  the multi-issuer validator has no validator to route it to. 401. */
  SSO_UNKNOWN_ISSUER = "SSO_UNKNOWN_ISSUER",
  /** A SaaS enterprise-federated identity that matched no pending invitation —
   *  provisioning is invite-gated, so it is denied rather than given an org. 403. */
  SSO_PROVISIONING_NOT_INVITED = "SSO_PROVISIONING_NOT_INVITED",
  /** #916: a malformed "Sign in with SSO" discovery body. */
  SSO_DISCOVERY_INVALID_PAYLOAD = "SSO_DISCOVERY_INVALID_PAYLOAD",
  /** #916: the per-IP limit on the anonymous SSO discovery lookup. */
  SSO_DISCOVERY_RATE_LIMITED = "SSO_DISCOVERY_RATE_LIMITED",

  // Content-Security-Policy reports (#1285)
  /** A CSP report body that is neither a legacy report nor a Reporting API batch. 400. */
  CSP_REPORT_INVALID = "CSP_REPORT_INVALID",
  /** The per-IP limit on the anonymous CSP report endpoint. 429. */
  CSP_REPORT_RATE_LIMITED = "CSP_REPORT_RATE_LIMITED",

  // Request lifecycle
  REQUEST_PAYLOAD_TOO_LARGE = "REQUEST_PAYLOAD_TOO_LARGE",
  REQUEST_BODY_INVALID_JSON = "REQUEST_BODY_INVALID_JSON",
  /** A request body that isn't application/json, which no route reads (#775). 415. */
  REQUEST_UNSUPPORTED_MEDIA_TYPE = "REQUEST_UNSUPPORTED_MEDIA_TYPE",
  /** A request URL or JSON body carrying U+0000, which no Postgres text or
   *  jsonb value can store (#805). Refused before any route runs. 400. */
  REQUEST_INVALID_CHARACTERS = "REQUEST_INVALID_CHARACTERS",
  /** A route param whose percent-encoding isn't valid UTF-8 (`%C0%80`, a
   *  truncated `%E0%A4%A`), which Express can't decode (#805). 400. */
  REQUEST_URL_INVALID_ENCODING = "REQUEST_URL_INVALID_ENCODING",
  /** Per-user fixed-window limit exceeded on the authenticated API
   *  (#574). Keyed by the Auth0 subject; fail-open on a Redis outage. 429. */
  API_RATE_LIMITED = "API_RATE_LIMITED",
  /** Boot-time deploy-mode guard (#579): DEPLOY_MODE is unknown, or the
   *  config contradicts the mode (e.g. residency carrying central Stripe
   *  credentials). Logged at fatal; the process exits non-zero. No HTTP
   *  surface — the app refuses to start. */
  DEPLOY_MODE_CONFIG_INVALID = "DEPLOY_MODE_CONFIG_INVALID",
  /** Boot-time guard (#1276): CONNECTOR_TYPES is set but names no connector
   *  type, or names an unknown one. Logged at fatal; the process exits
   *  non-zero. */
  CONNECTOR_TYPES_CONFIG_INVALID = "CONNECTOR_TYPES_CONFIG_INVALID",
  /** Boot-time guard (#1276): a connector_definitions row's is_active
   *  disagrees with CONNECTOR_TYPES (the setting changed without
   *  db:upgrade / db:seed). Logged at fatal; the process exits non-zero. */
  CONNECTOR_TYPES_OUT_OF_SYNC = "CONNECTOR_TYPES_OUT_OF_SYNC",
  /** Boot-time guard (#1275): OUTBOUND_ALLOWED_PRIVATE_HOSTS has an entry
   *  that doesn't parse or lies outside private address space. Logged at
   *  fatal; the process exits non-zero. */
  OUTBOUND_ALLOWLIST_CONFIG_INVALID = "OUTBOUND_ALLOWLIST_CONFIG_INVALID",
  /** Boot-time AI model guard (#1172, #1176): the connections, catalog,
   *  role overrides, BYO policy or caching setting are invalid. Logged at fatal; the process
   *  exits non-zero. No HTTP surface. */
  AI_MODEL_CONFIG_INVALID = "AI_MODEL_CONFIG_INVALID",
  /** Boot refused: the email settings are invalid, or the SMTP relay can't be
   *  reached or refuses the credentials (#1184). Logged at fatal. */
  EMAIL_CONFIG_INVALID = "EMAIL_CONFIG_INVALID",
  /** #956: SYSTEM_ID differs from the principal the database recorded. */
  SYSTEM_ID_MISMATCH = "SYSTEM_ID_MISMATCH",
  /** #956: the boot's system-principal check couldn't run (DB error). */
  SYSTEM_PRINCIPAL_CHECK_FAILED = "SYSTEM_PRINCIPAL_CHECK_FAILED",
  /** #956: the database predates 0134, so nothing is recorded to check. */
  SYSTEM_PRINCIPAL_UNRECORDED = "SYSTEM_PRINCIPAL_UNRECORDED",

  // Health
  HEALTH_CHECK_FAILED = "HEALTH_CHECK_FAILED",
  HEALTH_NOT_READY = "HEALTH_NOT_READY",

  // Organization
  ORGANIZATION_USER_NOT_FOUND = "ORGANIZATION_USER_NOT_FOUND",
  /** A member route's target isn't a member of the caller's org. Distinct
   *  from ORGANIZATION_USER_NOT_FOUND, which means the caller has no
   *  membership and makes the web sign them out. */
  ORGANIZATION_MEMBER_NOT_FOUND = "ORGANIZATION_MEMBER_NOT_FOUND",
  ORGANIZATION_NOT_FOUND = "ORGANIZATION_NOT_FOUND",
  /** #1035: `portalai demo delete`'s target is absent or already deleted. */
  DEMO_ORGANIZATION_NOT_FOUND = "DEMO_ORGANIZATION_NOT_FOUND",
  /** #1035: `portalai demo delete` only removes orgs `demo create` marked. */
  DEMO_ORGANIZATION_NOT_DEMO = "DEMO_ORGANIZATION_NOT_DEMO",
  ORGANIZATION_FETCH_FAILED = "ORGANIZATION_FETCH_FAILED",
  /** The authed user has no live membership in the target org (switch authz). */
  MEMBERSHIP_NOT_FOUND = "MEMBERSHIP_NOT_FOUND",
  ORGANIZATION_INVALID_PAYLOAD = "ORGANIZATION_INVALID_PAYLOAD",
  /** #848: an organization's workspace could not be provisioned: the
   *  database is missing a global seed row (the `sandbox` connector
   *  definition), or the organization row could not be read back once
   *  provisioning finished. A broken install, not a caller error. 500. */
  ORGANIZATION_PROVISIONING_FAILED = "ORGANIZATION_PROVISIONING_FAILED",
  /** #711: the request names an organization other than the caller's current
   *  one. A tenancy refusal, not a permission. 403. */
  ORGANIZATION_MISMATCH = "ORGANIZATION_MISMATCH",
  /** DELETE confirmation: `confirmationName` doesn't match the org's name. 400. */
  ORGANIZATION_CONFIRMATION_MISMATCH = "ORGANIZATION_CONFIRMATION_MISMATCH",
  /** DELETE cascade failed server-side (transaction rolled back). 500. */
  ORGANIZATION_DELETE_FAILED = "ORGANIZATION_DELETE_FAILED",
  /** #1179: the AI model settings PATCH body failed its schema. 400. */
  ORGANIZATION_AI_MODELS_INVALID_PAYLOAD = "ORGANIZATION_AI_MODELS_INVALID_PAYLOAD",
  ORGANIZATION_AI_MODELS_UPDATE_FAILED = "ORGANIZATION_AI_MODELS_UPDATE_FAILED",

  // AI model settings (#1179)
  /** A selection names a model this install doesn't offer for the feature:
   *  unknown, own-account only, not offered for the role, or retired. 400. */
  AI_MODEL_NOT_AVAILABLE = "AI_MODEL_NOT_AVAILABLE",
  /** A selection names a model the org's plan doesn't include. 403. */
  AI_MODEL_NOT_IN_PLAN = "AI_MODEL_NOT_IN_PLAN",

  // Org AI provider credentials (#1181)
  /** A credential body failed its schema, or a key file can't be read. 400. */
  AI_CREDENTIAL_INVALID_PAYLOAD = "AI_CREDENTIAL_INVALID_PAYLOAD",
  /** No such credential in the caller's org. 404. */
  AI_CREDENTIAL_NOT_FOUND = "AI_CREDENTIAL_NOT_FOUND",
  /** The org's plan doesn't include its own provider accounts. 403. */
  AI_CREDENTIAL_NOT_ENTITLED = "AI_CREDENTIAL_NOT_ENTITLED",
  /** The install doesn't allow the org's own account for the provider. 403. */
  AI_CREDENTIAL_PROVIDER_NOT_ALLOWED = "AI_CREDENTIAL_PROVIDER_NOT_ALLOWED",
  /** Another of the org's credentials has the name. 409. */
  AI_CREDENTIAL_NAME_TAKEN = "AI_CREDENTIAL_NAME_TAKEN",
  AI_CREDENTIAL_NAME_RESERVED = "AI_CREDENTIAL_NAME_RESERVED",
  /** The org holds the most credentials it can. 409. */
  AI_CREDENTIAL_LIMIT_REACHED = "AI_CREDENTIAL_LIMIT_REACHED",
  /** The provider refused the save-time test; `details.cause` says why. 422. */
  AI_CREDENTIAL_TEST_FAILED = "AI_CREDENTIAL_TEST_FAILED",
  /** AI features run on the credential; `details.roles` names them. 409. */
  AI_CREDENTIAL_IN_USE = "AI_CREDENTIAL_IN_USE",
  /** The credential changed while the request was testing it. 409. */
  AI_CREDENTIAL_CHANGED = "AI_CREDENTIAL_CHANGED",
  /** Saving or deleting a credential failed server-side. 500. */
  AI_CREDENTIAL_WRITE_FAILED = "AI_CREDENTIAL_WRITE_FAILED",
  // #1349: an organization's units.
  UNIT_INVALID_PAYLOAD = "UNIT_INVALID_PAYLOAD",
  UNIT_INVALID_QUERY = "UNIT_INVALID_QUERY",
  UNIT_NOT_FOUND = "UNIT_NOT_FOUND",
  UNIT_KEY_TAKEN = "UNIT_KEY_TAKEN",
  UNIT_KEY_RESERVED = "UNIT_KEY_RESERVED",
  UNIT_LIMIT_REACHED = "UNIT_LIMIT_REACHED",
  UNIT_IN_USE = "UNIT_IN_USE",
  UNIT_WRITE_FAILED = "UNIT_WRITE_FAILED",
  // Period sets (#1350)
  PERIOD_SET_INVALID_PAYLOAD = "PERIOD_SET_INVALID_PAYLOAD",
  PERIOD_SET_INVALID_QUERY = "PERIOD_SET_INVALID_QUERY",
  PERIOD_SET_NOT_FOUND = "PERIOD_SET_NOT_FOUND",
  PERIOD_SET_KEY_RESERVED = "PERIOD_SET_KEY_RESERVED",
  PERIOD_SET_KEY_TAKEN = "PERIOD_SET_KEY_TAKEN",
  PERIOD_SET_NAME_TAKEN = "PERIOD_SET_NAME_TAKEN",
  PERIOD_SET_LIMIT_REACHED = "PERIOD_SET_LIMIT_REACHED",
  PERIOD_SET_PERIODS_OVERLAP = "PERIOD_SET_PERIODS_OVERLAP",
  PERIOD_SET_NOT_A_YEAR = "PERIOD_SET_NOT_A_YEAR",
  PERIOD_SET_ANCHOR_MISMATCH = "PERIOD_SET_ANCHOR_MISMATCH",
  PERIOD_SET_IN_USE = "PERIOD_SET_IN_USE",
  PERIOD_SET_WRITE_FAILED = "PERIOD_SET_WRITE_FAILED",

  // Authorization / RBAC (#576)
  /** #711: only the owner may assign or remove the owner/admin roles. A rule
   *  about roles (an accepted heuristic, not a policy permission), so it names
   *  them. 403. */
  MEMBER_ROLE_ASSIGNMENT_RESTRICTED = "MEMBER_ROLE_ASSIGNMENT_RESTRICTED",
  /** #711: the caller lacks the permission the action needs. The message names
   *  it ("You don't have permission to manage billing."); policies govern
   *  permissions, so it never says which role. 403. */
  PERMISSION_DENIED = "PERMISSION_DENIED",
  /** A share/grant would give access the granter doesn't hold (boundary, #621). 403. */
  RBAC_GRANT_EXCEEDS_BOUNDARY = "RBAC_GRANT_EXCEEDS_BOUNDARY",
  /** The share grantee is not an active member of the organization (#621). 400. */
  RBAC_GRANTEE_NOT_MEMBER = "RBAC_GRANTEE_NOT_MEMBER",
  /** #845: a group or role grantee that doesn't exist in the org, or that the
   *  caller can't read (the same answer, so a deny reveals nothing). */
  RBAC_GRANTEE_NOT_FOUND = "RBAC_GRANTEE_NOT_FOUND",
  /** No grant with the given id in the caller's org (#621). 404. */
  GRANT_NOT_FOUND = "GRANT_NOT_FOUND",
  GRANT_SHARE_CHANGED = "GRANT_SHARE_CHANGED",
  /** #745: a `GET /api/grants` query that fails its schema. 400. */
  GRANT_INVALID_QUERY = "GRANT_INVALID_QUERY",
  // #1076: the command palette search.
  SEARCH_INVALID_QUERY = "SEARCH_INVALID_QUERY",
  /** A custom policy statement grants access the author doesn't hold (#622). 403. */
  RBAC_POLICY_EXCEEDS_BOUNDARY = "RBAC_POLICY_EXCEEDS_BOUNDARY",
  /** A policy statement is not a meaningful (verb × resource × scope) combination
   *  per the shared RESOURCE_CAPABILITIES matrix — e.g. `read page` (#630). 400. */
  RBAC_STATEMENT_INVALID = "RBAC_STATEMENT_INVALID",
  /** A system (immutable, seeded) role/policy cannot be edited or deleted (#622). 403. */
  RBAC_SYSTEM_IMMUTABLE = "RBAC_SYSTEM_IMMUTABLE",
  /** The org's tier does not include custom RBAC authoring (#622). 403. */
  RBAC_CUSTOM_NOT_ENTITLED = "RBAC_CUSTOM_NOT_ENTITLED",
  /** A per-org RBAC name (policy/role/group) collides with a live one (#622). 409. */
  RBAC_NAME_CONFLICT = "RBAC_NAME_CONFLICT",
  /** No custom policy with the given id in the caller's org (#622). 404. */
  POLICY_NOT_FOUND = "POLICY_NOT_FOUND",
  /** A group/role payload names a policy id that is not a live policy in the
   *  caller's org: absent, deleted or another org's, indistinguishably (#681). 400. */
  RBAC_POLICY_UNKNOWN = "RBAC_POLICY_UNKNOWN",
  /** No custom role with the given id in the caller's org (#622). 404. */
  ROLE_NOT_FOUND = "ROLE_NOT_FOUND",
  /** No group with the given id in the caller's org (#622). 404. */
  GROUP_NOT_FOUND = "GROUP_NOT_FOUND",
  /** #1248: a malformed `GET /api/groups/mine` query. 400. */
  GROUP_INVALID_QUERY = "GROUP_INVALID_QUERY",

  // Seats / invitations (#584)
  /** Invite target is already a live member of the org. 409. */
  MEMBER_ALREADY_EXISTS = "MEMBER_ALREADY_EXISTS",
  /** A live pending invite for this (org, email) already exists — resend it
   *  rather than creating a duplicate. 409. */
  INVITATION_ALREADY_PENDING = "INVITATION_ALREADY_PENDING",
  /** The tier seat cap (accepted members + pending invites) is reached. 409. */
  SEAT_LIMIT_EXCEEDED = "SEAT_LIMIT_EXCEEDED",
  /** No live invitation for the given id/token. 404. */
  INVITATION_NOT_FOUND = "INVITATION_NOT_FOUND",
  /** The invitation has expired and can no longer be accepted. 410. */
  INVITATION_EXPIRED = "INVITATION_EXPIRED",
  /** Production has no real web origin to build an invite link on
   *  (`WEB_APP_URL` unset or loopback), so it refuses rather than hand out a
   *  dead link (#889). 503. */
  INVITATION_LINK_UNCONFIGURED = "INVITATION_LINK_UNCONFIGURED",
  /** The caller asked for an invitation email on an install with email off
   *  (`EMAIL_PROVIDER` unset), so nothing was written (#1184). 409. */
  EMAIL_NOT_CONFIGURED = "EMAIL_NOT_CONFIGURED",
  /** `POST /api/webhooks/ses` on an install with no `SES_EVENTS_TOPIC_ARN`,
   *  so no SES events are expected (#1184). 404. */
  WEBHOOK_SES_UNCONFIGURED = "WEBHOOK_SES_UNCONFIGURED",
  /** Production has no public `PUBLIC_API_BASE_URL` / `WEB_APP_URL`; logged
   *  once per setting at startup, naming what it breaks (#891). */
  PUBLIC_URL_UNCONFIGURED = "PUBLIC_URL_UNCONFIGURED",
  /** A webhook tool that must call back (a streaming pull, or staging a large
   *  result) refused: this server has no public API address (#891). Returned
   *  as a typed tool result. */
  WEBHOOK_CALLBACK_UNCONFIGURED = "WEBHOOK_CALLBACK_UNCONFIGURED",
  /** Removing this member would strand the org with no owner. 409. */
  LAST_OWNER_REMOVAL = "LAST_OWNER_REMOVAL",
  /** A set-roles that would leave the member with no roles (≥1-role guard). 409. */
  MEMBER_MIN_ONE_ROLE = "MEMBER_MIN_ONE_ROLE",
  /** Removing the owner role from the org's last owner (#620). 409. */
  LAST_OWNER_ROLE_REMOVAL = "LAST_OWNER_ROLE_REMOVAL",

  // Billing (#176)
  /** Stripe env keys absent in this environment. 503. */
  BILLING_NOT_CONFIGURED = "BILLING_NOT_CONFIGURED",
  /** Org already has a live subscription — plan changes go through the portal (Q1). 409. */
  BILLING_ALREADY_SUBSCRIBED = "BILLING_ALREADY_SUBSCRIBED",
  /** Org is on a managed custom tier — self-serve checkout is server-blocked (D5). 409. */
  BILLING_TIER_MANAGED = "BILLING_TIER_MANAGED",
  /** Malformed checkout body (missing/invalid `tier`). 400. */
  BILLING_INVALID_PAYLOAD = "BILLING_INVALID_PAYLOAD",
  /** Requested tier doesn't exist or isn't in the self-serve plan list. 404. */
  BILLING_TIER_NOT_FOUND = "BILLING_TIER_NOT_FOUND",
  /** Requested tier is listed but carries no Stripe price. 400. */
  BILLING_TIER_NOT_PURCHASABLE = "BILLING_TIER_NOT_PURCHASABLE",
  /** Portal requires a Stripe customer; the org has never checked out. 409. */
  BILLING_NO_SUBSCRIPTION = "BILLING_NO_SUBSCRIPTION",
  /** Stripe checkout-session call failed. 502. */
  BILLING_CHECKOUT_FAILED = "BILLING_CHECKOUT_FAILED",
  /** Stripe portal-session call failed. 502. */
  BILLING_PORTAL_FAILED = "BILLING_PORTAL_FAILED",
  /** A billing sync couldn't read the customer's subscriptions from Stripe (#939). 502. */
  BILLING_SYNC_FAILED = "BILLING_SYNC_FAILED",

  // AWS Marketplace entitlement rail (#568)
  /** The marketplace webhook was hit but the rail isn't configured. 404. */
  MARKETPLACE_NOT_CONFIGURED = "MARKETPLACE_NOT_CONFIGURED",
  /** SNS message signature verification failed (or the body was malformed). 400. */
  MARKETPLACE_SIGNATURE_INVALID = "MARKETPLACE_SIGNATURE_INVALID",
  /** A mutating request against a read-only org (lapsed marketplace term). 403. */
  ORG_ENTITLEMENT_EXPIRED = "ORG_ENTITLEMENT_EXPIRED",

  // Public site config (#311)
  /** A public tier carries a stripePriceId whose price will not resolve
   *  (Stripe outage or deleted price). 503 — fail closed so the site build
   *  fails loudly instead of publishing a misleading contact card. */
  SITE_CONFIG_PRICE_UNRESOLVED = "SITE_CONFIG_PRICE_UNRESOLVED",
  /** Per-IP fixed-window limit exceeded on the anonymous public router. 429. */
  SITE_CONFIG_RATE_LIMITED = "SITE_CONFIG_RATE_LIMITED",
  /** Snapshot assembly failed for any other reason, or the assembled
   *  snapshot failed its own contract on the way out. 500. */
  SITE_CONFIG_FETCH_FAILED = "SITE_CONFIG_FETCH_FAILED",

  // Connector runtime config (#580)
  /** The assembled connector config failed its own contract on the way out,
   *  or assembly threw. 500 — defensive; the payload is a pure env read. */
  CONNECTOR_CONFIG_FETCH_FAILED = "CONNECTOR_CONFIG_FETCH_FAILED",

  // Webhooks
  WEBHOOK_MISSING_SIGNATURE = "WEBHOOK_MISSING_SIGNATURE",
  WEBHOOK_INVALID_SIGNATURE = "WEBHOOK_INVALID_SIGNATURE",
  WEBHOOK_INVALID_PAYLOAD = "WEBHOOK_INVALID_PAYLOAD",
  WEBHOOK_SYNC_FAILED = "WEBHOOK_SYNC_FAILED",
  WEBHOOK_MISSING_SECRET = "WEBHOOK_MISSING_SECRET",

  // Connector Definitions
  CONNECTOR_DEFINITION_NOT_FOUND = "CONNECTOR_DEFINITION_NOT_FOUND",
  CONNECTOR_DEFINITION_FETCH_FAILED = "CONNECTOR_DEFINITION_FETCH_FAILED",
  CONNECTOR_DEFINITION_INVALID_QUERY = "CONNECTOR_DEFINITION_INVALID_QUERY",
  /** #1276: the connector type isn't active on this install, so nothing may
   *  create, set up, sync or write through it. Reads and delete stay open. */
  CONNECTOR_TYPE_NOT_OFFERED = "CONNECTOR_TYPE_NOT_OFFERED",

  // Connector Instances
  CONNECTOR_INSTANCE_NOT_FOUND = "CONNECTOR_INSTANCE_NOT_FOUND",
  CONNECTOR_INSTANCE_FETCH_FAILED = "CONNECTOR_INSTANCE_FETCH_FAILED",
  CONNECTOR_INSTANCE_INVALID_PAYLOAD = "CONNECTOR_INSTANCE_INVALID_PAYLOAD",
  CONNECTOR_INSTANCE_INVALID_QUERY = "CONNECTOR_INSTANCE_INVALID_QUERY",
  CONNECTOR_INSTANCE_CREATE_FAILED = "CONNECTOR_INSTANCE_CREATE_FAILED",
  CONNECTOR_INSTANCE_USER_NOT_FOUND = "CONNECTOR_INSTANCE_USER_NOT_FOUND",
  CONNECTOR_INSTANCE_DELETE_FAILED = "CONNECTOR_INSTANCE_DELETE_FAILED",
  CONNECTOR_INSTANCE_UPDATE_FAILED = "CONNECTOR_INSTANCE_UPDATE_FAILED",
  CONNECTOR_INSTANCE_WRITE_DISABLED = "CONNECTOR_INSTANCE_WRITE_DISABLED",
  CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED = "CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED",

  // Session
  SESSION_PROMPT_INVALID = "SESSION_PROMPT_INVALID",
  SESSION_STREAM_FAILED = "SESSION_STREAM_FAILED",
  SESSION_USER_NOT_FOUND = "SESSION_USER_NOT_FOUND",

  // Jobs
  JOB_NOT_FOUND = "JOB_NOT_FOUND",
  JOB_ALREADY_TERMINAL = "JOB_ALREADY_TERMINAL",
  JOB_ENQUEUE_FAILED = "JOB_ENQUEUE_FAILED",
  JOB_UNAUTHORIZED = "JOB_UNAUTHORIZED",
  JOB_INVALID_PAYLOAD = "JOB_INVALID_PAYLOAD",
  JOB_INVALID_QUERY = "JOB_INVALID_QUERY",
  JOB_FETCH_FAILED = "JOB_FETCH_FAILED",
  JOB_CANCEL_FAILED = "JOB_CANCEL_FAILED",
  JOB_SUBSCRIBE_FAILED = "JOB_SUBSCRIBE_FAILED",
  JOB_USER_NOT_FOUND = "JOB_USER_NOT_FOUND",
  /**
   * Returned (409) when a mutation targets an entity that has a
   * non-terminal job in flight against it. The route surfaces the
   * blocking job ids + types in `details.runningJobs` so the client
   * can show which background work the user is racing.
   */
  ENTITY_LOCKED_BY_JOB = "ENTITY_LOCKED_BY_JOB",

  // Column Definitions
  COLUMN_DEFINITION_NOT_FOUND = "COLUMN_DEFINITION_NOT_FOUND",
  COLUMN_DEFINITION_FETCH_FAILED = "COLUMN_DEFINITION_FETCH_FAILED",
  COLUMN_DEFINITION_INVALID_PAYLOAD = "COLUMN_DEFINITION_INVALID_PAYLOAD",
  COLUMN_DEFINITION_INVALID_QUERY = "COLUMN_DEFINITION_INVALID_QUERY",
  COLUMN_DEFINITION_CREATE_FAILED = "COLUMN_DEFINITION_CREATE_FAILED",
  /** #1484: the organization already has a live column definition with this key. 409; `details.key`. */
  COLUMN_DEFINITION_KEY_TAKEN = "COLUMN_DEFINITION_KEY_TAKEN",
  COLUMN_DEFINITION_UPDATE_FAILED = "COLUMN_DEFINITION_UPDATE_FAILED",
  COLUMN_DEFINITION_DELETE_FAILED = "COLUMN_DEFINITION_DELETE_FAILED",
  COLUMN_DEFINITION_USER_NOT_FOUND = "COLUMN_DEFINITION_USER_NOT_FOUND",
  COLUMN_DEFINITION_HAS_DEPENDENCIES = "COLUMN_DEFINITION_HAS_DEPENDENCIES",
  COLUMN_DEFINITION_TYPE_CHANGE_BLOCKED = "COLUMN_DEFINITION_TYPE_CHANGE_BLOCKED",
  COLUMN_DEFINITION_KEY_IMMUTABLE = "COLUMN_DEFINITION_KEY_IMMUTABLE",
  COLUMN_DEFINITION_SYSTEM_READONLY = "COLUMN_DEFINITION_SYSTEM_READONLY",
  COLUMN_DEFINITION_INVALID_VALIDATION_PATTERN = "COLUMN_DEFINITION_INVALID_VALIDATION_PATTERN",
  COLUMN_DEFINITION_UNIT_UNKNOWN = "COLUMN_DEFINITION_UNIT_UNKNOWN",

  // Connector Entities
  CONNECTOR_ENTITY_NOT_FOUND = "CONNECTOR_ENTITY_NOT_FOUND",
  CONNECTOR_ENTITY_FETCH_FAILED = "CONNECTOR_ENTITY_FETCH_FAILED",
  CONNECTOR_ENTITY_INVALID_PAYLOAD = "CONNECTOR_ENTITY_INVALID_PAYLOAD",
  CONNECTOR_ENTITY_INVALID_QUERY = "CONNECTOR_ENTITY_INVALID_QUERY",
  CONNECTOR_ENTITY_CREATE_FAILED = "CONNECTOR_ENTITY_CREATE_FAILED",
  CONNECTOR_ENTITY_DELETE_FAILED = "CONNECTOR_ENTITY_DELETE_FAILED",
  CONNECTOR_ENTITY_UPDATE_FAILED = "CONNECTOR_ENTITY_UPDATE_FAILED",
  CONNECTOR_ENTITY_USER_NOT_FOUND = "CONNECTOR_ENTITY_USER_NOT_FOUND",
  CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR = "CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR",
  ENTITY_HAS_EXTERNAL_REFERENCES = "ENTITY_HAS_EXTERNAL_REFERENCES",

  // Field Mappings
  FIELD_MAPPING_NOT_FOUND = "FIELD_MAPPING_NOT_FOUND",
  FIELD_MAPPING_FETCH_FAILED = "FIELD_MAPPING_FETCH_FAILED",
  FIELD_MAPPING_INVALID_PAYLOAD = "FIELD_MAPPING_INVALID_PAYLOAD",
  FIELD_MAPPING_INVALID_QUERY = "FIELD_MAPPING_INVALID_QUERY",
  FIELD_MAPPING_CREATE_FAILED = "FIELD_MAPPING_CREATE_FAILED",
  FIELD_MAPPING_DUPLICATE_COLUMN = "FIELD_MAPPING_DUPLICATE_COLUMN",
  FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY = "FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY",
  FIELD_MAPPING_INVALID_NORMALIZED_KEY = "FIELD_MAPPING_INVALID_NORMALIZED_KEY",
  FIELD_MAPPING_INVALID_ENUM_VALUES = "FIELD_MAPPING_INVALID_ENUM_VALUES",
  FIELD_MAPPING_INVALID_FORMAT = "FIELD_MAPPING_INVALID_FORMAT",
  FIELD_MAPPING_UPDATE_FAILED = "FIELD_MAPPING_UPDATE_FAILED",
  FIELD_MAPPING_DELETE_FAILED = "FIELD_MAPPING_DELETE_FAILED",
  FIELD_MAPPING_DELETE_HAS_RECORDS = "FIELD_MAPPING_DELETE_HAS_RECORDS",
  FIELD_MAPPING_DELETE_IN_VIEW = "FIELD_MAPPING_DELETE_IN_VIEW",
  FIELD_MAPPING_KEY_IN_VIEW = "FIELD_MAPPING_KEY_IN_VIEW",
  FIELD_MAPPING_USER_NOT_FOUND = "FIELD_MAPPING_USER_NOT_FOUND",
  FIELD_MAPPING_BIDIRECTIONAL_VALIDATION_FAILED = "FIELD_MAPPING_BIDIRECTIONAL_VALIDATION_FAILED",
  FIELD_MAPPING_BIDIRECTIONAL_TARGET_NOT_FOUND = "FIELD_MAPPING_BIDIRECTIONAL_TARGET_NOT_FOUND",

  // Revalidation
  REVALIDATION_ENQUEUE_FAILED = "REVALIDATION_ENQUEUE_FAILED",

  // Bulk actions (#1304)
  BULK_ACTION_START_FAILED = "BULK_ACTION_START_FAILED",
  BULK_ACTION_INVALID_PAYLOAD = "BULK_ACTION_INVALID_PAYLOAD",
  /** A row the action would leave as it is (a role already held or not held). */
  BULK_ACTION_ROW_UNCHANGED = "BULK_ACTION_ROW_UNCHANGED",

  // Entity Records
  ENTITY_RECORD_NOT_FOUND = "ENTITY_RECORD_NOT_FOUND",
  ENTITY_RECORD_FETCH_FAILED = "ENTITY_RECORD_FETCH_FAILED",
  ENTITY_RECORD_IMPORT_FAILED = "ENTITY_RECORD_IMPORT_FAILED",
  ENTITY_RECORD_INVALID_PAYLOAD = "ENTITY_RECORD_INVALID_PAYLOAD",
  ENTITY_RECORD_INVALID_FILTER = "ENTITY_RECORD_INVALID_FILTER",
  ENTITY_RECORD_INVALID_QUERY = "ENTITY_RECORD_INVALID_QUERY",
  ENTITY_RECORD_DELETE_FAILED = "ENTITY_RECORD_DELETE_FAILED",
  ENTITY_RECORD_UPDATE_FAILED = "ENTITY_RECORD_UPDATE_FAILED",
  ENTITY_RECORD_CREATE_FAILED = "ENTITY_RECORD_CREATE_FAILED",

  // Entity Tags
  ENTITY_TAG_NOT_FOUND = "ENTITY_TAG_NOT_FOUND",
  ENTITY_TAG_FETCH_FAILED = "ENTITY_TAG_FETCH_FAILED",
  ENTITY_TAG_INVALID_PAYLOAD = "ENTITY_TAG_INVALID_PAYLOAD",
  ENTITY_TAG_INVALID_QUERY = "ENTITY_TAG_INVALID_QUERY",
  ENTITY_TAG_CREATE_FAILED = "ENTITY_TAG_CREATE_FAILED",
  ENTITY_TAG_UPDATE_FAILED = "ENTITY_TAG_UPDATE_FAILED",
  ENTITY_TAG_DELETE_FAILED = "ENTITY_TAG_DELETE_FAILED",

  // Favorites (#1072)
  FAVORITE_INVALID_PAYLOAD = "FAVORITE_INVALID_PAYLOAD",
  FAVORITE_UPDATE_FAILED = "FAVORITE_UPDATE_FAILED",
  ENTITY_TAG_DUPLICATE_NAME = "ENTITY_TAG_DUPLICATE_NAME",
  ENTITY_TAG_USER_NOT_FOUND = "ENTITY_TAG_USER_NOT_FOUND",

  // Entity Tag Assignments
  ENTITY_TAG_ASSIGNMENT_NOT_FOUND = "ENTITY_TAG_ASSIGNMENT_NOT_FOUND",
  ENTITY_TAG_ASSIGNMENT_FETCH_FAILED = "ENTITY_TAG_ASSIGNMENT_FETCH_FAILED",
  ENTITY_TAG_ASSIGNMENT_CREATE_FAILED = "ENTITY_TAG_ASSIGNMENT_CREATE_FAILED",
  ENTITY_TAG_ASSIGNMENT_DELETE_FAILED = "ENTITY_TAG_ASSIGNMENT_DELETE_FAILED",
  ENTITY_TAG_ASSIGNMENT_ALREADY_EXISTS = "ENTITY_TAG_ASSIGNMENT_ALREADY_EXISTS",
  /** #745: a tag-assignment request that fails its schema. */
  ENTITY_TAG_ASSIGNMENT_INVALID_PAYLOAD = "ENTITY_TAG_ASSIGNMENT_INVALID_PAYLOAD",

  // Entity Groups
  ENTITY_GROUP_NOT_FOUND = "ENTITY_GROUP_NOT_FOUND",
  ENTITY_GROUP_FETCH_FAILED = "ENTITY_GROUP_FETCH_FAILED",
  ENTITY_GROUP_INVALID_PAYLOAD = "ENTITY_GROUP_INVALID_PAYLOAD",
  /** #745: an entity-group query that fails its schema. */
  ENTITY_GROUP_INVALID_QUERY = "ENTITY_GROUP_INVALID_QUERY",
  ENTITY_GROUP_CREATE_FAILED = "ENTITY_GROUP_CREATE_FAILED",
  ENTITY_GROUP_UPDATE_FAILED = "ENTITY_GROUP_UPDATE_FAILED",
  ENTITY_GROUP_DELETE_FAILED = "ENTITY_GROUP_DELETE_FAILED",
  ENTITY_GROUP_DUPLICATE_NAME = "ENTITY_GROUP_DUPLICATE_NAME",
  ENTITY_GROUP_USER_NOT_FOUND = "ENTITY_GROUP_USER_NOT_FOUND",

  // Entity Group Members
  ENTITY_GROUP_MEMBER_NOT_FOUND = "ENTITY_GROUP_MEMBER_NOT_FOUND",
  ENTITY_GROUP_MEMBER_FETCH_FAILED = "ENTITY_GROUP_MEMBER_FETCH_FAILED",
  ENTITY_GROUP_MEMBER_CREATE_FAILED = "ENTITY_GROUP_MEMBER_CREATE_FAILED",
  ENTITY_GROUP_MEMBER_UPDATE_FAILED = "ENTITY_GROUP_MEMBER_UPDATE_FAILED",
  ENTITY_GROUP_MEMBER_DELETE_FAILED = "ENTITY_GROUP_MEMBER_DELETE_FAILED",
  ENTITY_GROUP_MEMBER_ALREADY_EXISTS = "ENTITY_GROUP_MEMBER_ALREADY_EXISTS",
  ENTITY_GROUP_MEMBER_LINK_FIELD_INVALID = "ENTITY_GROUP_MEMBER_LINK_FIELD_INVALID",
  ENTITY_GROUP_MEMBER_PRIMARY_CONFLICT = "ENTITY_GROUP_MEMBER_PRIMARY_CONFLICT",
  /** #745: an entity-group-member request that fails its schema. */
  ENTITY_GROUP_MEMBER_INVALID_PAYLOAD = "ENTITY_GROUP_MEMBER_INVALID_PAYLOAD",
  /** #745: an entity-group-member query that fails its schema. */
  ENTITY_GROUP_MEMBER_INVALID_QUERY = "ENTITY_GROUP_MEMBER_INVALID_QUERY",

  // Metadata
  METADATA_MISSING_AUTH = "METADATA_MISSING_AUTH",
  METADATA_USER_NOT_FOUND = "METADATA_USER_NOT_FOUND",
  METADATA_ORGANIZATION_NOT_FOUND = "METADATA_ORGANIZATION_NOT_FOUND",
  METADATA_FETCH_FAILED = "METADATA_FETCH_FAILED",

  // Stations
  STATION_NOT_FOUND = "STATION_NOT_FOUND",
  STATION_SCOPE_VIOLATION = "STATION_SCOPE_VIOLATION",
  /** #674: an attachment id is missing, in another org, or not readable by
   *  the caller. One code for all three, so it never confirms existence. */
  STATION_ATTACHMENT_NOT_READABLE = "STATION_ATTACHMENT_NOT_READABLE",
  /** #706: a create/update body that fails its schema (incl. unknown keys). */
  STATION_INVALID_PAYLOAD = "STATION_INVALID_PAYLOAD",
  STATION_INVALID_QUERY = "STATION_INVALID_QUERY",
  STATION_FETCH_FAILED = "STATION_FETCH_FAILED",
  STATION_CREATE_FAILED = "STATION_CREATE_FAILED",
  STATION_UPDATE_FAILED = "STATION_UPDATE_FAILED",
  STATION_DELETE_FAILED = "STATION_DELETE_FAILED",

  // Portals
  PORTAL_NOT_FOUND = "PORTAL_NOT_FOUND",
  PORTAL_RESULT_NOT_FOUND = "PORTAL_RESULT_NOT_FOUND",
  /** #742: a portal / pin request body that fails validation. */
  PORTAL_INVALID_PAYLOAD = "PORTAL_INVALID_PAYLOAD",
  PORTAL_INVALID_QUERY = "PORTAL_INVALID_QUERY",
  PORTAL_RESULT_INVALID_PAYLOAD = "PORTAL_RESULT_INVALID_PAYLOAD",
  PORTAL_RESULT_INVALID_QUERY = "PORTAL_RESULT_INVALID_QUERY",
  /**
   * The addressed block's type is outside `PINNABLE_BLOCK_TYPES` (transient
   * kinds), it has no pinned-content contract yet, or its content fails that
   * contract. Durable viz kinds pin since #312 (supersedes the #273 gate).
   */
  PORTAL_RESULT_TYPE_NOT_PINNABLE = "PORTAL_RESULT_TYPE_NOT_PINNABLE",
  /** The requested `blockIndex` is outside the target message's blocks. */
  PORTAL_RESULT_BLOCK_INDEX_INVALID = "PORTAL_RESULT_BLOCK_INDEX_INVALID",
  /**
   * #640: a data block with no re-executable query — refused at pin time, and
   * answered by the data route for a pin saved before #640 without one.
   */
  PORTAL_RESULT_NOT_REEXECUTABLE = "PORTAL_RESULT_NOT_REEXECUTABLE",
  /**
   * #640: the pin's definer can no longer reach its data (removed from the org,
   * or lost access to the views its query reads). Sent only to a caller who
   * can manage the pin; everyone else gets `PORTAL_RESULT_DATA_UNAVAILABLE`.
   */
  PORTAL_RESULT_DEFINER_ACCESS_LOST = "PORTAL_RESULT_DEFINER_ACCESS_LOST",
  /**
   * #1248: the group a pin runs as was deleted. Sent only to a caller who can
   * choose whose access the pin runs with (`publish`); everyone else gets
   * `PORTAL_RESULT_DATA_UNAVAILABLE`.
   */
  PORTAL_RESULT_DEFINER_GROUP_DELETED = "PORTAL_RESULT_DEFINER_GROUP_DELETED",
  /** #1248: a pin can run as a group only for one of its members. */
  PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER = "PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER",
  /**
   * #1248: the group reads a view the caller can't, so running the pin as
   * the group would show its readers data the caller can't see themselves.
   * `details.views` names those views.
   */
  PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER = "PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER",
  /** #1248: a pin can't switch to each viewer: the views its query names
   *  couldn't be recorded from its current access. */
  PORTAL_RESULT_SOURCES_UNRESOLVED = "PORTAL_RESULT_SOURCES_UNRESOLVED",
  /** #1248: a viewer's choice of view for a pin source that isn't one of
   *  their candidates (readable, projecting every column the pin uses). */
  PORTAL_RESULT_SOURCE_INVALID = "PORTAL_RESULT_SOURCE_INVALID",
  /**
   * #1389: the view or entity a pin was made from was deleted. Shown to every
   * reader of the pin: a pin's source is named to them anyway, and its
   * deletion reveals no record data.
   */
  PORTAL_RESULT_SOURCE_DELETED = "PORTAL_RESULT_SOURCE_DELETED",
  /** #1248: viewer sources asked of a pin that doesn't run as each viewer. */
  PORTAL_RESULT_NOT_VIEWER_MODE = "PORTAL_RESULT_NOT_VIEWER_MODE",
  /** #1248: the body of a viewer source choice failed its schema. */
  PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD = "PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD",
  /** #1248: the body of a definer change or preview failed its schema. */
  PORTAL_RESULT_DEFINER_INVALID_PAYLOAD = "PORTAL_RESULT_DEFINER_INVALID_PAYLOAD",
  /**
   * #640: the neutral form of the above, for a reader who doesn't manage the
   * pin — it says nothing about another user's access.
   */
  PORTAL_RESULT_DATA_UNAVAILABLE = "PORTAL_RESULT_DATA_UNAVAILABLE",
  PORTAL_INVALID_STATION = "PORTAL_INVALID_STATION",
  PORTAL_STATION_NO_TOOLS = "PORTAL_STATION_NO_TOOLS",
  PORTAL_STREAM_FAILED = "PORTAL_STREAM_FAILED",
  /** #1139: a message sent while the portal's newest turn is still generating. */
  PORTAL_TURN_IN_PROGRESS = "PORTAL_TURN_IN_PROGRESS",
  /** #1244: a cancel sent when the portal has no answer being generated. */
  PORTAL_TURN_NOT_RUNNING = "PORTAL_TURN_NOT_RUNNING",
  /** #1244: the cancel couldn't be recorded (Redis unavailable). */
  PORTAL_TURN_CANCEL_UNAVAILABLE = "PORTAL_TURN_CANCEL_UNAVAILABLE",

  // Toolpacks
  TOOLPACK_NOT_FOUND = "TOOLPACK_NOT_FOUND",
  STATION_INVALID_TOOLPACK = "STATION_INVALID_TOOLPACK",
  /** #1052: a pack change that would leave the station with no tool pack. */
  STATION_TOOLPACK_REQUIRED = "STATION_TOOLPACK_REQUIRED",
  TOOLPACK_INVALID_PAYLOAD = "TOOLPACK_INVALID_PAYLOAD",
  TOOLPACK_INVALID_QUERY = "TOOLPACK_INVALID_QUERY",
  TOOLPACK_NAME_CONFLICT = "TOOLPACK_NAME_CONFLICT",
  TOOLPACK_TOOL_NAME_CONFLICT = "TOOLPACK_TOOL_NAME_CONFLICT",
  TOOLPACK_SCHEMA_FETCH_FAILED = "TOOLPACK_SCHEMA_FETCH_FAILED",
  TOOLPACK_SCHEMA_TOO_LARGE = "TOOLPACK_SCHEMA_TOO_LARGE",
  TOOLPACK_SCHEMA_INVALID = "TOOLPACK_SCHEMA_INVALID",
  TOOLPACK_CAPABILITY_INVALID = "TOOLPACK_CAPABILITY_INVALID",
  TOOLPACK_URL_NOT_HTTPS = "TOOLPACK_URL_NOT_HTTPS",
  TOOLPACK_URL_PRIVATE_HOST = "TOOLPACK_URL_PRIVATE_HOST",
  /** #1163: a toolpack URL on a port that isn't 80, 443 or one the install's private-host allow-list names. */
  TOOLPACK_URL_PORT_NOT_ALLOWED = "TOOLPACK_URL_PORT_NOT_ALLOWED",
  TOOLPACK_RUNTIME_TOO_LARGE = "TOOLPACK_RUNTIME_TOO_LARGE",
  TOOLPACK_RUNTIME_INVALID = "TOOLPACK_RUNTIME_INVALID",
  /**
   * The toolpack server answered a schema, metadata or runtime request with a
   * redirect. Toolpack URLs aren't followed through redirects; register the
   * final URL (#931). 502.
   */
  TOOLPACK_REDIRECT_REFUSED = "TOOLPACK_REDIRECT_REFUSED",
  TOOLPACK_SIGNING_SECRET_NOT_INITIALIZED = "TOOLPACK_SIGNING_SECRET_NOT_INITIALIZED",
  /**
   * The toolpack server refused a signed registration or refresh fetch
   * (401/403 from `/schema` or `/metadata`): its signing secret doesn't match
   * the one registered (#911). 502.
   */
  TOOLPACK_SIGNATURE_REJECTED = "TOOLPACK_SIGNATURE_REJECTED",
  /** Org's tier does not include custom toolpacks (#214). 403. */
  TOOLPACK_NOT_ENTITLED = "TOOLPACK_NOT_ENTITLED",
  /**
   * A station write tried to newly attach a built-in pack the org's tier
   * doesn't include (#284). 403. Only *newly added* slugs are rejected —
   * already-persisted ones stay writable so a downgrade never makes a
   * station un-editable.
   */
  STATION_TOOLPACK_NOT_ENTITLED = "STATION_TOOLPACK_NOT_ENTITLED",

  // Layout Plans (connector_instance_layout_plans)
  LAYOUT_PLAN_INVALID_PAYLOAD = "LAYOUT_PLAN_INVALID_PAYLOAD",
  LAYOUT_PLAN_NOT_FOUND = "LAYOUT_PLAN_NOT_FOUND",
  LAYOUT_PLAN_INTERPRET_FAILED = "LAYOUT_PLAN_INTERPRET_FAILED",
  LAYOUT_PLAN_EDIT_AFTER_COMMIT = "LAYOUT_PLAN_EDIT_AFTER_COMMIT",
  LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND = "LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND",
  LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED = "LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED",
  LAYOUT_PLAN_DRIFT_BLOCKER = "LAYOUT_PLAN_DRIFT_BLOCKER",
  LAYOUT_PLAN_DRIFT_HALT = "LAYOUT_PLAN_DRIFT_HALT",
  LAYOUT_PLAN_COMMIT_FAILED = "LAYOUT_PLAN_COMMIT_FAILED",
  LAYOUT_PLAN_BLOCKER_WARNINGS = "LAYOUT_PLAN_BLOCKER_WARNINGS",
  LAYOUT_PLAN_INVALID_REFERENCE = "LAYOUT_PLAN_INVALID_REFERENCE",
  LAYOUT_PLAN_DUPLICATE_NORMALIZED_KEY = "LAYOUT_PLAN_DUPLICATE_NORMALIZED_KEY",
  LAYOUT_PLAN_DUPLICATE_ENTITY = "LAYOUT_PLAN_DUPLICATE_ENTITY",

  // File upload parse endpoint
  FILE_UPLOAD_PARSE_INVALID_PAYLOAD = "FILE_UPLOAD_PARSE_INVALID_PAYLOAD",
  /** #745: a file-upload query (sheet-slice) that fails its schema. */
  FILE_UPLOAD_PARSE_INVALID_QUERY = "FILE_UPLOAD_PARSE_INVALID_QUERY",
  /** #1458: an upload with no sheet holding rows and columns; names each file. */
  FILE_UPLOAD_PARSE_EMPTY = "FILE_UPLOAD_PARSE_EMPTY",
  FILE_UPLOAD_PARSE_UNSUPPORTED = "FILE_UPLOAD_PARSE_UNSUPPORTED",
  FILE_UPLOAD_PARSE_TOO_LARGE = "FILE_UPLOAD_PARSE_TOO_LARGE",
  FILE_UPLOAD_PARSE_FAILED = "FILE_UPLOAD_PARSE_FAILED",

  // Streaming upload pipeline
  FILE_UPLOAD_NOT_FOUND = "FILE_UPLOAD_NOT_FOUND",
  FILE_UPLOAD_INVALID_STATE = "FILE_UPLOAD_INVALID_STATE",
  FILE_UPLOAD_S3_NOT_PRESENT = "FILE_UPLOAD_S3_NOT_PRESENT",
  FILE_UPLOAD_TOO_MANY_FILES = "FILE_UPLOAD_TOO_MANY_FILES",
  FILE_UPLOAD_SESSION_NOT_FOUND = "FILE_UPLOAD_SESSION_NOT_FOUND",
  FILE_UPLOAD_SLICE_OUT_OF_BOUNDS = "FILE_UPLOAD_SLICE_OUT_OF_BOUNDS",
  FILE_UPLOAD_SLICE_TOO_LARGE = "FILE_UPLOAD_SLICE_TOO_LARGE",
  FILE_UPLOAD_S3_CONFIG_MISSING = "FILE_UPLOAD_S3_CONFIG_MISSING",

  // Google OAuth (google-sheets connector)
  GOOGLE_OAUTH_NOT_CONFIGURED = "GOOGLE_OAUTH_NOT_CONFIGURED",
  GOOGLE_OAUTH_AUTHORIZE_FAILED = "GOOGLE_OAUTH_AUTHORIZE_FAILED",
  GOOGLE_OAUTH_INVALID_STATE = "GOOGLE_OAUTH_INVALID_STATE",
  /** The user cancelled or declined Google's consent screen (#924). */
  GOOGLE_OAUTH_ACCESS_DENIED = "GOOGLE_OAUTH_ACCESS_DENIED",
  /** Google redirected to the callback with any other `error` (#924). */
  GOOGLE_OAUTH_PROVIDER_ERROR = "GOOGLE_OAUTH_PROVIDER_ERROR",
  GOOGLE_OAUTH_EXCHANGE_FAILED = "GOOGLE_OAUTH_EXCHANGE_FAILED",
  GOOGLE_OAUTH_USERINFO_FAILED = "GOOGLE_OAUTH_USERINFO_FAILED",
  GOOGLE_OAUTH_DEFINITION_NOT_FOUND = "GOOGLE_OAUTH_DEFINITION_NOT_FOUND",
  GOOGLE_OAUTH_REFRESH_FAILED = "GOOGLE_OAUTH_REFRESH_FAILED",

  // Google Sheets connector data ops
  GOOGLE_SHEETS_INVALID_INSTANCE_ID = "GOOGLE_SHEETS_INVALID_INSTANCE_ID",
  GOOGLE_SHEETS_LIST_FAILED = "GOOGLE_SHEETS_LIST_FAILED",
  GOOGLE_SHEETS_FETCH_FAILED = "GOOGLE_SHEETS_FETCH_FAILED",
  GOOGLE_SHEETS_INVALID_PAYLOAD = "GOOGLE_SHEETS_INVALID_PAYLOAD",

  // Microsoft OAuth (microsoft-excel connector)
  MICROSOFT_OAUTH_NOT_CONFIGURED = "MICROSOFT_OAUTH_NOT_CONFIGURED",
  MICROSOFT_OAUTH_AUTHORIZE_FAILED = "MICROSOFT_OAUTH_AUTHORIZE_FAILED",
  MICROSOFT_OAUTH_INVALID_STATE = "MICROSOFT_OAUTH_INVALID_STATE",
  /** The user cancelled or declined Microsoft's consent screen (#924). */
  MICROSOFT_OAUTH_ACCESS_DENIED = "MICROSOFT_OAUTH_ACCESS_DENIED",
  /** Microsoft redirected to the callback with any other `error` (#924). */
  MICROSOFT_OAUTH_PROVIDER_ERROR = "MICROSOFT_OAUTH_PROVIDER_ERROR",
  MICROSOFT_OAUTH_EXCHANGE_FAILED = "MICROSOFT_OAUTH_EXCHANGE_FAILED",
  MICROSOFT_OAUTH_NO_REFRESH_TOKEN = "MICROSOFT_OAUTH_NO_REFRESH_TOKEN",
  MICROSOFT_OAUTH_USERINFO_FAILED = "MICROSOFT_OAUTH_USERINFO_FAILED",
  MICROSOFT_OAUTH_DEFINITION_NOT_FOUND = "MICROSOFT_OAUTH_DEFINITION_NOT_FOUND",
  MICROSOFT_OAUTH_REFRESH_FAILED = "MICROSOFT_OAUTH_REFRESH_FAILED",
  /**
   * Surfaced when an `invalid_grant` from refresh appears to be a
   * rotation race (another process already rotated the refresh token).
   * The cache layer attempts a single retry against the freshly-read
   * token; this code distinguishes "we tried to recover" from a
   * first-time `MICROSOFT_OAUTH_REFRESH_FAILED`.
   */
  MICROSOFT_OAUTH_REFRESH_TOKEN_RACE = "MICROSOFT_OAUTH_REFRESH_TOKEN_RACE",

  // Microsoft Excel connector data ops
  MICROSOFT_EXCEL_INVALID_INSTANCE_ID = "MICROSOFT_EXCEL_INVALID_INSTANCE_ID",
  MICROSOFT_EXCEL_LIST_FAILED = "MICROSOFT_EXCEL_LIST_FAILED",
  MICROSOFT_EXCEL_FETCH_FAILED = "MICROSOFT_EXCEL_FETCH_FAILED",
  MICROSOFT_EXCEL_INVALID_PAYLOAD = "MICROSOFT_EXCEL_INVALID_PAYLOAD",
  MICROSOFT_EXCEL_FILE_TOO_LARGE = "MICROSOFT_EXCEL_FILE_TOO_LARGE",
  MICROSOFT_EXCEL_UNSUPPORTED_FORMAT = "MICROSOFT_EXCEL_UNSUPPORTED_FORMAT",
  /**
   * The connected Microsoft account has no OneDrive — its Entra tenant
   * carries no SharePoint Online license, or the identity is a guest
   * (`#EXT#`) with no drive provisioned. An eligibility gate on the
   * connection rather than an upstream fault, in the same family as
   * `REST_API_MISSING_CREDENTIALS`: 409, and remediable by the user
   * reconnecting a different account.
   */
  MICROSOFT_EXCEL_NO_ONEDRIVE = "MICROSOFT_EXCEL_NO_ONEDRIVE",

  // Sync (Phase D)
  /**
   * @deprecated as of `RECORD_IDENTITY_REVIEW.spec.md` Phase B. The
   * gsheets adapter no longer emits this code — `rowPosition` identity
   * is now an advisory (`identityWarnings`), not a hard refusal. Kept in
   * the enum for backward compatibility with consumers that match on the
   * string.
   */
  LAYOUT_PLAN_SYNC_INELIGIBLE_IDENTITY = "LAYOUT_PLAN_SYNC_INELIGIBLE_IDENTITY",
  SYNC_ALREADY_RUNNING = "SYNC_ALREADY_RUNNING",
  /** Connector type does not implement `syncInstance` (file-upload, sandbox, etc.). */
  SYNC_NOT_SUPPORTED = "SYNC_NOT_SUPPORTED",

  // Wide-table reconciler
  /**
   * The reconciler detected that a `field_mapping`'s column-definition type
   * differs from the type already applied to its wide-table column. It
   * refuses these.
   */
  WIDE_TABLE_TYPE_CHANGE_UNSUPPORTED = "WIDE_TABLE_TYPE_CHANGE_UNSUPPORTED",
  /** The reconciler raised any non-type-change error while applying DDL. */
  WIDE_TABLE_RECONCILE_FAILED = "WIDE_TABLE_RECONCILE_FAILED",
  /** Logged-only — boot drift check failed and the app refuses to start. */
  WIDE_TABLE_DRIFT_AT_BOOT = "WIDE_TABLE_DRIFT_AT_BOOT",
  /**
   * #316: one or more geometry values in an import were unparseable and were
   * rejected (not written) rather than coerced to NULL — fail-closed, so an
   * unmappable feature never masquerades as an absent one. Reported with the
   * offending `sourceId`s in the sync summary.
   */
  GEOMETRY_INVALID_ON_IMPORT = "GEOMETRY_INVALID_ON_IMPORT",
  /**
   * #316: a geometry source declared a spatial reference id PostGIS does not
   * know (absent from `spatial_ref_sys`), so it cannot be reprojected to 4326.
   */
  GIS_SRID_UNSUPPORTED = "GIS_SRID_UNSUPPORTED",
  /**
   * #316: the referenced map block/pin does not exist, has no durable pipeline,
   * or belongs to another org. One code for all three so a cross-org probe
   * can't distinguish "not yours" from "doesn't exist" — no existence leak.
   */
  MAP_TILE_NOT_FOUND = "MAP_TILE_NOT_FOUND",
  /** #742: a malformed tile address (zoom, x/y or blockIndex). */
  MAP_TILE_INVALID_REQUEST = "MAP_TILE_INVALID_REQUEST",
  /**
   * #316: the tile query exceeded `statement_timeout`. The widget renders an
   * error tile rather than blank ground, so a slow layer is visible.
   */
  MAP_TILE_TIMEOUT = "MAP_TILE_TIMEOUT",
  /**
   * #698: the per-process tile admission gate is saturated (queue full, or the
   * wait for a slot timed out). Sent as `503` with `Retry-After`; the widget
   * shows a busy notice and pauses tile fetches for that window.
   */
  MAP_TILE_BUSY = "MAP_TILE_BUSY",
  MAP_TILE_RATE_LIMITED = "MAP_TILE_RATE_LIMITED",
  /**
   * #698: the request's first DB query waited longer than the admission
   * deadline for a pool connection, so it was cancelled before it ran — the
   * request applied no write. `503`; safe to retry.
   */
  DB_ADMISSION_TIMEOUT = "DB_ADMISSION_TIMEOUT",
  /**
   * #698: the client disconnected and the request's pending DB work was
   * cancelled. `499` (client closed request) — nobody receives it; it keeps
   * these out of the 5xx stream.
   */
  REQUEST_ABANDONED = "REQUEST_ABANDONED",
  /**
   * #314: `visualize_map` received a spec that failed `MapSpecSchema`
   * (e.g. 0 or >8 layers, a polygons/lines layer bound to a lat/lng source, a
   * malformed style expression, or a missing required field). Returned as a
   * typed tool result the agent relays and repairs — never a partial render.
   */
  MAP_SPEC_INVALID = "MAP_SPEC_INVALID",
  /**
   * #316: a `json → geometry` column-type transition pre-flight found rows
   * whose stored value is not parseable as GeoJSON. The conversion is refused
   * (no ALTER) and the offending `sourceId`s are named so they can be fixed at
   * source. Unlike a re-label transition, this one rewrites data — Postgres
   * would abort the whole ALTER on the first bad row with an opaque error.
   */
  GEOMETRY_CONVERSION_FAILED = "GEOMETRY_CONVERSION_FAILED",

  // Admin / re-sync trigger
  /** A wide-table resync trigger failed to fan out to one or more instances. */
  WIDE_TABLE_RESYNC_FAILED = "WIDE_TABLE_RESYNC_FAILED",
  /** A dissolve re-enqueue trigger (#541) failed before enqueuing. */
  DISSOLVE_REENQUEUE_FAILED = "DISSOLVE_REENQUEUE_FAILED",

  // Curated views (#599)
  /** A curated view's `filter` failed `FilterGroup` validation. */
  CURATED_VIEW_INVALID_FILTER = "CURATED_VIEW_INVALID_FILTER",
  /** #644: a curated view's SQL filter failed validation (or its dry-run). */
  CURATED_VIEW_INVALID_FILTER_SQL = "CURATED_VIEW_INVALID_FILTER_SQL",
  /** #644: a stored SQL filter no longer renders or runs; the view fails closed. */
  CURATED_VIEW_FILTER_SQL_BROKEN = "CURATED_VIEW_FILTER_SQL_BROKEN",
  /** #644: the org's tier doesn't include advanced (SQL) view filters. */
  CURATED_VIEW_FILTER_SQL_NOT_ENTITLED = "CURATED_VIEW_FILTER_SQL_NOT_ENTITLED",
  /** #644: the filter suggester failed, or its suggestion didn't validate. */
  CURATED_VIEW_FILTER_SUGGEST_FAILED = "CURATED_VIEW_FILTER_SUGGEST_FAILED",
  /** #678: a records `sortBy` names a projected column whose type can't be
   *  sorted (json, arrays). */
  CURATED_VIEW_INVALID_SORT = "CURATED_VIEW_INVALID_SORT",
  CURATED_VIEW_INVALID_QUERY = "CURATED_VIEW_INVALID_QUERY",
  CURATED_VIEW_NOT_FOUND = "CURATED_VIEW_NOT_FOUND",
  CURATED_VIEW_DUPLICATE_KEY = "CURATED_VIEW_DUPLICATE_KEY",
  CURATED_VIEW_INVALID_PAYLOAD = "CURATED_VIEW_INVALID_PAYLOAD",
  CURATED_VIEW_FETCH_FAILED = "CURATED_VIEW_FETCH_FAILED",
  CURATED_VIEW_CREATE_FAILED = "CURATED_VIEW_CREATE_FAILED",
  CURATED_VIEW_UPDATE_FAILED = "CURATED_VIEW_UPDATE_FAILED",
  CURATED_VIEW_DELETE_FAILED = "CURATED_VIEW_DELETE_FAILED",
  /** #645: a curated_view_share tool call failed unexpectedly. */
  CURATED_VIEW_SHARE_FAILED = "CURATED_VIEW_SHARE_FAILED",
  /** #1036: a curated_view_attach tool call failed unexpectedly. */
  CURATED_VIEW_ATTACH_FAILED = "CURATED_VIEW_ATTACH_FAILED",
  /** #1036: a curated_view_detach tool call failed unexpectedly. */
  CURATED_VIEW_DETACH_FAILED = "CURATED_VIEW_DETACH_FAILED",
  /** #1036: a station_list tool call failed unexpectedly. */
  STATION_LIST_FAILED = "STATION_LIST_FAILED",

  // Portal SQL surface (Phase 3)
  /** The LLM-supplied SQL hit the deny-list or other safety guard. */
  PORTAL_SQL_FORBIDDEN = "PORTAL_SQL_FORBIDDEN",
  /** Postgres' `statement_timeout` fired on a portal sql_query. */
  PORTAL_SQL_TIMEOUT = "PORTAL_SQL_TIMEOUT",
  /** #1267: a handle page's query string is invalid (offset with cursor, a
   *  limit out of range, an offset past the saved rows). 400. */
  PORTAL_SQL_INVALID_QUERY = "PORTAL_SQL_INVALID_QUERY",
  /** #1267: too many pages past a result's saved rows in this window
   *  (each re-runs the query). 429 with Retry-After. */
  PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED = "PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED",
  /** #1267: a handle page's cursor is malformed, or belongs to another
   *  result (its query or order), or the handle can't continue. 400. */
  PORTAL_SQL_HANDLE_CURSOR_INVALID = "PORTAL_SQL_HANDLE_CURSOR_INVALID",
  /** #660: the restricted reader role agent SQL runs under is missing or
   *  over-privileged, so the SQL tools refuse rather than run as the API's
   *  own role. 503. */
  PORTAL_SQL_UNAVAILABLE = "PORTAL_SQL_UNAVAILABLE",

  // sql_query job-tier escalation (#130 E1b)
  /** The query is long/expensive (EXPLAIN cost over threshold, or it hit the
   *  30s synchronous backstop) and must run as an async job; the agent didn't
   *  set `acknowledgeCost: true`. Mirrors the bulk cost-ack gate. 400. */
  SQL_QUERY_COST_NOT_ACKNOWLEDGED = "SQL_QUERY_COST_NOT_ACKNOWLEDGED",
  /** `acknowledgeCost: true` was set but server-side enforcement rejected —
   *  either no prior escalation exists for this portal+query, or the user
   *  hasn't replied since (the agent retried in the same turn). 400. */
  SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID = "SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID",
  /** The escalated sql_query job was cancelled before it finished. 409. */
  SQL_QUERY_JOB_CANCELLED = "SQL_QUERY_JOB_CANCELLED",
  /** The escalated sql_query job failed off-thread; see `error`. 400. */
  SQL_QUERY_JOB_FAILED = "SQL_QUERY_JOB_FAILED",
  /** The escalated sql_query job didn't finish within the turn's wait,
   *  queue time included (#1459), and was cancelled. 409. */
  SQL_QUERY_JOB_TIMED_OUT = "SQL_QUERY_JOB_TIMED_OUT",

  // REST API Connector (Phase 1)
  /** Network error, DNS failure, timeout, or non-2xx response during a probe / sync fetch. */
  REST_API_FETCH_FAILED = "REST_API_FETCH_FAILED",
  /**
   * A REST request was refused before it was sent: the URL (or a redirect
   * hop) resolves to an address that isn't public, isn't http(s), redirected
   * more than 5 times, or redirected a body that can't be resent (#931).
   * `details.reason` says which. 502, never retried.
   */
  REST_API_URL_BLOCKED = "REST_API_URL_BLOCKED",
  /** #1163: a REST base URL on a port that isn't 80, 443 or one the install's private-host allow-list names. */
  REST_API_URL_PORT_NOT_ALLOWED = "REST_API_URL_PORT_NOT_ALLOWED",
  /** Response body isn't valid JSON. */
  REST_API_INVALID_JSON = "REST_API_INVALID_JSON",
  /** Walking `recordsPath` returned `undefined`. */
  REST_API_RECORDS_PATH_NOT_FOUND = "REST_API_RECORDS_PATH_NOT_FOUND",
  /** Walking `recordsPath` returned a non-array value. */
  REST_API_RECORDS_PATH_NOT_ARRAY = "REST_API_RECORDS_PATH_NOT_ARRAY",
  /** Endpoint route lookup miss (entity not configured on this instance). */
  REST_API_ENDPOINT_NOT_FOUND = "REST_API_ENDPOINT_NOT_FOUND",
  /** `assertSyncEligibility` short-circuit — instance has no endpoints. */
  REST_API_NO_ENDPOINTS_CONFIGURED = "REST_API_NO_ENDPOINTS_CONFIGURED",
  /** Zod validation failure on endpoint config payload. */
  REST_API_INVALID_CONFIG = "REST_API_INVALID_CONFIG",
  /**
   * Response body exceeded `MAX_RESPONSE_BYTES` (default 500 MB) on the
   * buffered fetch path — used by JSONata transform + Preview / probe.
   * Streaming-eligible syncs (`recordsPath` + `pagination: "none"`) don't
   * hit this; they parse incrementally via `streamFetchRecords`.
   */
  REST_API_RESPONSE_TOO_LARGE = "REST_API_RESPONSE_TOO_LARGE",
  /**
   * The streaming parser emitted a single record whose serialized JSON
   * exceeded `maxRecordBytes` (default 50 MB). Almost always means
   * `recordsPath` is pointing at a non-array node or the document root.
   */
  REST_API_RECORD_TOO_LARGE = "REST_API_RECORD_TOO_LARGE",
  /**
   * Caller tried to iterate a `recordsStream` more than once. Programmer
   * error — the underlying `ReadableStream` is single-use; `fetchJson` is
   * the right primitive for callers that need a snapshot.
   */
  REST_API_STREAM_ALREADY_CONSUMED = "REST_API_STREAM_ALREADY_CONSUMED",
  /** Unhandled error in the rest-api endpoints router — 500 fallback. */
  REST_API_OPERATION_FAILED = "REST_API_OPERATION_FAILED",
  /**
   * JSONata transform failed to parse or threw at runtime. Carried on
   * ApiError.details as `{ kind: "parse" | "runtime", message: string }`.
   * In probe context the pipeline catches this and returns a result with
   * `degradation: "transform-failed"` + `transformError`. In sync context
   * the error propagates as a normal adapter failure.
   */
  REST_API_TRANSFORM_FAILED = "REST_API_TRANSFORM_FAILED",
  /**
   * The JSONata transform suggester failed irrecoverably —
   * model timeout, network error, or a response that didn't conform to
   * the `{ expression: string }` schema. Mapped to HTTP 502 on the
   * `/api/connector-instances/suggest-transform` route. The
   * `JsonataSuggestError.reason` discriminator (timeout /
   * network-error / malformed-response) goes on the structured log
   * line, not the response body.
   *
   * Distinct from validation-warning paths: when the model returns an
   * expression that fails server-side validation against the sample
   * response, the route still returns 200 with a `warning` field —
   * only model failures surface this error code.
   */
  REST_API_TRANSFORM_SUGGEST_FAILED = "REST_API_TRANSFORM_SUGGEST_FAILED",
  /**
   * Authentication failure during sync, test-connection, or auth application:
   *   - 401/403 response from upstream (502, raised by the adapter when
   *     fetchJson reports an auth-bearing status).
   *   - `config.auth.mode` and `credentials.mode` disagree (500 — the
   *     instance is internally inconsistent; surfaced with
   *     `details.mismatch: { configMode, credentialsMode }`).
   *   - Credentials missing for a non-`none` mode at apply-time (500 —
   *     surfaced with `details.reason: "missing"`).
   */
  REST_API_AUTH_FAILED = "REST_API_AUTH_FAILED",
  /**
   * `assertSyncEligibility` rejects a sync when the instance's
   * `config.auth.mode` is non-`none` but credentials are missing,
   * empty, or fail Zod parsing. Surfaced as 409 from the eligibility
   * gate (route layer), not from the adapter itself.
   */
  REST_API_MISSING_CREDENTIALS = "REST_API_MISSING_CREDENTIALS",
  /**
   * Shared `POST /api/connector-instances/:id/test-connection` route
   * resolved an adapter that doesn't implement `testConnection`. 404
   * — lives outside the `REST_API_*` namespace because it's a generic
   * route concern that any adapter can opt into.
   */
  TEST_CONNECTION_NOT_SUPPORTED = "TEST_CONNECTION_NOT_SUPPORTED",
  /**
   * A header / queryParam / bodyTemplate string references a `{{name}}`
   * placeholder outside the closed set ({cursor, pageNumber}). Fired
   * by `applyTemplate` at sync/test-connection time and by the
   * frontend lint at save time. Closed-set substitution is what
   * makes templating safe to ship without a sandbox.
   */
  REST_API_TEMPLATE_UNKNOWN_VARIABLE = "REST_API_TEMPLATE_UNKNOWN_VARIABLE",
  /**
   * Upstream returned 429 (#1310). `withRetry` waits out only a standard
   * `Retry-After` of up to 30 s, twice; otherwise it surfaces this as 502
   * with `details.attempts` and, when the upstream sent one, its wait as
   * `details.upstreamRetryAfterMs`. A sync retries later on a wait of up
   * to 15 minutes (`connector-sync.processor.ts`), and fails otherwise.
   */
  REST_API_RATE_LIMITED = "REST_API_RATE_LIMITED",
  /**
   * A sync with no user page limit reached the platform ceiling
   * (`MAX_PAGES`, 1,000) without finding the end — a misbehaving
   * upstream, or a pagination config that never terminates. Enforced
   * by `PageBudget` (#1164); the message points at the per-endpoint
   * Max pages / Max records limits, which stop a sync early as a
   * success instead. 502.
   */
  REST_API_PAGINATION_EXCEEDED = "REST_API_PAGINATION_EXCEEDED",
  /**
   * #1164: the cursor (or relay `endCursor`) strategy got a cursor it
   * already followed this run, so pagination would never end. 502.
   */
  REST_API_PAGINATION_CURSOR_REPEATED = "REST_API_PAGINATION_CURSOR_REPEATED",
  /**
   * #1164: `linkHeader` / `linkBody` pagination got a next-page URL it
   * already followed this run. The URL is never echoed (an apiKey placed
   * in the query would ride it). 502.
   */
  REST_API_PAGINATION_NEXT_URL_REPEATED = "REST_API_PAGINATION_NEXT_URL_REPEATED",
  /**
   * #1164: `pageOffset` pagination got the same records as the previous
   * page, typically an upstream ignoring the page parameter. 502.
   */
  REST_API_PAGINATION_PAGE_REPEATED = "REST_API_PAGINATION_PAGE_REPEATED",
  /**
   * #1164: a GRAPHQL endpoint's response (HTTP 200) carried a non-empty
   * `errors` array. A failure even alongside partial `data`, so a half
   * result is never ingested. The message quotes the first upstream
   * message; `details.messages` holds up to 5 (500 chars each) and
   * `details.count` all of them. 502.
   */
  REST_API_GRAPHQL_ERRORS = "REST_API_GRAPHQL_ERRORS",
  /**
   * The cursor strategy's `cursorResponsePath` doesn't exist on the
   * first page's response body. On subsequent pages the missing path
   * is interpreted as a termination signal; only the first page
   * treats the absence as a configuration error. 502.
   */
  REST_API_CURSOR_NOT_FOUND = "REST_API_CURSOR_NOT_FOUND",
  /**
   * `linkBody` pagination — the configured `nextUrlPath` doesn't
   * resolve on the first page's response body. Subsequent pages treat
   * the missing path as a termination signal (upstream signaling
   * end-of-list); the first-page case is a config error. 502.
   */
  REST_API_NEXT_URL_NOT_FOUND = "REST_API_NEXT_URL_NOT_FOUND",
  /**
   * `linkBody` pagination — the path resolved but the value isn't a
   * string. Common cause: upstream changed schema and the response
   * shape no longer matches the configured path. 502.
   */
  REST_API_NEXT_URL_INVALID = "REST_API_NEXT_URL_INVALID",
  /**
   * Pagination config is malformed (e.g. a cursor strategy with an
   * empty `cursorResponsePath`). Surfaced by the route's validation
   * pre-flight. 400.
   */
  REST_API_PAGINATION_INVALID = "REST_API_PAGINATION_INVALID",
  /**
   * Org-wide entity-key uniqueness violated. Connector entity keys must
   * be unique per organization so `field_mapping.refEntityKey` resolves
   * unambiguously.
   */
  CONNECTOR_ENTITY_KEY_CONFLICT = "CONNECTOR_ENTITY_KEY_CONFLICT",

  // Large-data-ops — bulk writes (#85)
  /** EXPLAIN of the user expression / source filter failed against PG. 400. */
  BULK_JOB_EXPRESSION_INVALID = "BULK_JOB_EXPRESSION_INVALID",
  /** Agent's `keyField` doesn't match any wide-column on the source. 400. */
  BULK_JOB_KEY_FIELD_INVALID = "BULK_JOB_KEY_FIELD_INVALID",
  /** #1441: a `matchBy` entry names the source entity, a target no write
   *  uses, or a target another entry already names. 400. */
  BULK_JOB_MATCH_TARGET_INVALID = "BULK_JOB_MATCH_TARGET_INVALID",
  /** #1441: a `matchBy` column isn't a wide column on its target. 400. */
  BULK_JOB_MATCH_COLUMN_INVALID = "BULK_JOB_MATCH_COLUMN_INVALID",
  /** #1441: a `matchBy` column is neither text nor a number. 400. */
  BULK_JOB_MATCH_COLUMN_TYPE = "BULK_JOB_MATCH_COLUMN_TYPE",
  /** #1441: a write sets the column its target is matched on, which would
   *  change which records later batches match. 400. */
  BULK_JOB_MATCH_COLUMN_WRITTEN = "BULK_JOB_MATCH_COLUMN_WRITTEN",
  /** #1418: a write targets another entity and no `keyField` says which of
   *  its records each source row fills. 400. */
  BULK_JOB_KEY_FIELD_REQUIRED = "BULK_JOB_KEY_FIELD_REQUIRED",
  /** #1418: a `keyField` on a job whose writes all target the source entity,
   *  which is filled record by record. 400. */
  BULK_JOB_KEY_FIELD_NOT_ALLOWED = "BULK_JOB_KEY_FIELD_NOT_ALLOWED",
  /** Source has more records than `MAX_BULK_RECORDS`. 400. */
  BULK_JOB_MAX_RECORDS_EXCEEDED = "BULK_JOB_MAX_RECORDS_EXCEEDED",
  /** A per-batch transaction exceeded its wall-clock budget. */
  BULK_JOB_BATCH_TIMEOUT = "BULK_JOB_BATCH_TIMEOUT",
  /** Job was cancelled by the user; partial results may be present. */
  BULK_JOB_CANCELLED = "BULK_JOB_CANCELLED",
  /** Some records failed validation/upsert; details in `partialFailures`. */
  BULK_JOB_PARTIAL_FAILURE = "BULK_JOB_PARTIAL_FAILURE",
  /** #1443: a per-record failure in a transform's `partialFailures`. The
   *  source record has no key value (NULL, empty or only spaces), so a
   *  write to another entity matched by key wrote nothing for it. */
  BULK_TRANSFORM_KEY_MISSING = "BULK_TRANSFORM_KEY_MISSING",
  /** #1441: a record's key isn't a number, so it can't be compared with the
   *  number column the transform fills another entity's records by. */
  BULK_TRANSFORM_KEY_INVALID = "BULK_TRANSFORM_KEY_INVALID",

  // Large-data-ops — reads (#85)
  /** The query handle's cached data has expired from Redis (24h TTL). */
  READ_HANDLE_EXPIRED = "READ_HANDLE_EXPIRED",
  /** SSE channel dropped mid-stream. Client should fetch the snapshot. */
  READ_STREAM_INTERRUPTED = "READ_STREAM_INTERRUPTED",

  // Visualization widget refresh (#270)
  /** No refreshable `d3` widget at `{messageId, blockIndex}` visible to the
   *  caller — covers a missing message, an out-of-range or non-`d3` block, and
   *  a cross-org caller (one code, so cross-org existence never leaks). */
  VIZ_WIDGET_NOT_FOUND = "VIZ_WIDGET_NOT_FOUND",
  /** The `d3` block exists but carries no durable pipeline (pre-#270 mint);
   *  it can't auto-refresh — the user re-runs the prompt for live data. */
  VIZ_WIDGET_NOT_REFRESHABLE = "VIZ_WIDGET_NOT_REFRESHABLE",
  /** #1038: the widget's query no longer matches what the caller can read (a
   *  view grant revoked, the view detached from the station, or a column it
   *  names dropped from the view). Its data isn't shown, stored or live. */
  VIZ_WIDGET_DATA_UNAVAILABLE = "VIZ_WIDGET_DATA_UNAVAILABLE",
  /** #1038: the widget-refresh body isn't `{ messageId, blockIndex }`. */
  VIZ_WIDGET_INVALID_PAYLOAD = "VIZ_WIDGET_INVALID_PAYLOAD",
  /** The per-org widget-refresh rate limit tripped (#270 abuse backstop). */
  VIZ_REFRESH_RATE_LIMITED = "VIZ_REFRESH_RATE_LIMITED",

  // Large-data-ops — tool dispatch (#85, Phase 4)
  /** Tool exists but didn't declare `bulkDispatch` metadata. */
  BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE = "BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE",
  /** `acknowledgeCost: true` was set but server-side enforcement rejected — either no prior
   *  rejection exists for this portal+job-signature, or the user hasn't sent a message
   *  since the prior rejection (the agent retried in the same turn). */
  BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID = "BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID",
  /** Tool declared `costHint: "expensive"` and call didn't set `acknowledgeCost: true`. */
  BULK_DISPATCH_COST_NOT_ACKNOWLEDGED = "BULK_DISPATCH_COST_NOT_ACKNOWLEDGED",
  /** rows-by-id request exceeded the per-call id-count cap. */
  BULK_DISPATCH_TOO_MANY_IDS = "BULK_DISPATCH_TOO_MANY_IDS",
  /** Geocoding provider unreachable / errored — a typed result the agent relays, never fabricated coordinates (#315). */
  GEOCODE_PROVIDER_UNAVAILABLE = "GEOCODE_PROVIDER_UNAVAILABLE",
  /** The provider returned no match for the address / coordinates (#315). */
  GEOCODE_ADDRESS_UNRESOLVED = "GEOCODE_ADDRESS_UNRESOLVED",
  /** Geocoded, but saving the geometry to the record failed (a database
   *  error, not the provider) (#719). */
  GEOCODE_WRITE_FAILED = "GEOCODE_WRITE_FAILED",

  // Subscription tiers (#172)
  /** The default subscription tier row is not seeded — a 500-class invariant
   *  violation (`resolveTier` cannot fall back). Should be impossible post-seed. */
  TIER_DEFAULT_MISSING = "TIER_DEFAULT_MISSING",

  // Tool cost gate (#169)
  /** Per-minute rate limit for the org's tier exceeded for this cost class. */
  TOOL_USAGE_RATE_LIMITED = "TOOL_USAGE_RATE_LIMITED",
  /** The org's billing-period unit allocation for this cost class is exhausted. */
  TOOL_USAGE_QUOTA_EXCEEDED = "TOOL_USAGE_QUOTA_EXCEEDED",
  /** #498: the tier's un-charged agent-turn send ceiling (fixed UTC
   *  minute/day window) is exhausted. 429 with Retry-After; nothing is
   *  written or charged. */
  AGENT_TURN_LIMITED = "AGENT_TURN_LIMITED",

  // Per-caller tool-authorization gate (#629)
  /** The caller lacks permission for a write the agent attempted; the gate
   *  returns this as a typed tool result (never a throw) so the agent relays
   *  it to the user. Fail-closed. */
  TOOL_PERMISSION_DENIED = "TOOL_PERMISSION_DENIED",
  /** #829: a tool named a parent (an entity, a connector) that is missing,
   *  in another org or unreadable to the caller. Typed tool result; an
   *  unreadable object reads as absent, as on REST. */
  TOOL_TARGET_NOT_FOUND = "TOOL_TARGET_NOT_FOUND",
  /** #769: too many lock-gated agent writes are running in this process. */
  TOOL_WRITE_BUSY = "TOOL_WRITE_BUSY",
  /** A built-in tool's input carrying U+0000 (#805). Typed tool result; the
   *  tool never runs and the call is never charged. */
  TOOL_INPUT_INVALID_CHARACTERS = "TOOL_INPUT_INVALID_CHARACTERS",
  /** #846: the AI SDK refused a tool call's input against the tool's schema
   *  before it ran; the message is the schema's reason. */
  TOOL_INPUT_INVALID = "TOOL_INPUT_INVALID",
  /** #1489: the turn has started a bulk job, so it can only explain itself:
   *  the tool didn't run. Typed tool result. */
  PORTAL_TURN_CLOSED_BY_JOB = "PORTAL_TURN_CLOSED_BY_JOB",
  /** A tool named a column its entity doesn't have, or one of the wrong
   *  kind. The message lists the entity's column keys, so the agent uses a
   *  real one rather than guessing again (#1232). Typed tool result. */
  TOOL_COLUMN_INVALID = "TOOL_COLUMN_INVALID",
  /** #846: a tool threw instead of returning a result. The thrown text is
   *  logged, never stored (it can carry DB detail, #687). */
  TOOL_EXECUTION_FAILED = "TOOL_EXECUTION_FAILED",
  /** #1244: the turn stopped (cancelled or out of time) while this tool was
   *  still running, and it didn't finish in time to be saved. Stored in
   *  place of its result, so history keeps the call. */
  TOOL_OUTCOME_UNKNOWN = "TOOL_OUTCOME_UNKNOWN",

  // Tool usage ledger (#179)
  /** Malformed itemized-usage query (unknown sortBy / bad pagination). 400. */
  USAGE_LEDGER_INVALID_QUERY = "USAGE_LEDGER_INVALID_QUERY",
  /** Itemized-usage read failed. 500. */
  USAGE_LEDGER_FETCH_FAILED = "USAGE_LEDGER_FETCH_FAILED",
  /** Maintenance-queue status read (schedulers + recent runs) failed. 500. */
  MAINTENANCE_FETCH_FAILED = "MAINTENANCE_FETCH_FAILED",

  // Security audit log (#575)
  /** Malformed audit-log query (unknown sortBy / bad pagination). 400. */
  AUDIT_LOG_INVALID_QUERY = "AUDIT_LOG_INVALID_QUERY",
  /** Audit-log read failed. 500. */
  AUDIT_LOG_FETCH_FAILED = "AUDIT_LOG_FETCH_FAILED",

  // Compute-tool purity (#114)
  /** Compute input (rows resolved from a query handle, or inline rows)
   *  exceeded COMPUTE_MAX_ROWS — too many rows for an in-memory compute. 400. */
  COMPUTE_INPUT_TOO_LARGE = "COMPUTE_INPUT_TOO_LARGE",
  /** A `rows` output declaring `production.onLarge: "error"` exceeded its
   *  inline threshold (#161) — the output mirror of COMPUTE_INPUT_TOO_LARGE. 400. */
  COMPUTE_OUTPUT_TOO_LARGE = "COMPUTE_OUTPUT_TOO_LARGE",

  // Webhook compute scaling (#124)
  /** The webhook read/write token is unknown or malformed. 401. */
  WEBHOOK_READ_TOKEN_INVALID = "WEBHOOK_READ_TOKEN_INVALID",
  /** The webhook read/write token has expired (TTL elapsed or revoked). 401. */
  WEBHOOK_READ_TOKEN_EXPIRED = "WEBHOOK_READ_TOKEN_EXPIRED",
  /** The token is valid but scoped to a different handle/org/mode than the
   *  request targets. 403. */
  WEBHOOK_HANDLE_SCOPE_MISMATCH = "WEBHOOK_HANDLE_SCOPE_MISMATCH",
  /** A webhook returned a `{ resultHandle }` that doesn't resolve to a staged
   *  handle for the caller's org. 400. */
  WEBHOOK_RESULT_HANDLE_INVALID = "WEBHOOK_RESULT_HANDLE_INVALID",
}

/**
 * Default `recommendation` per `ApiCode`, used by error constructors
 * that don't override per call site. Optional — only the codes
 * intended to surface to the agent + UI have entries.
 *
 * Added under #85 for the large-data-ops error envelope work.
 */
export const ApiCodeDefaultRecommendation: Partial<Record<ApiCode, string>> = {
  [ApiCode.TOOL_WRITE_BUSY]:
    "Too many changes are running at once. Try the change again in a moment.",
  [ApiCode.ENTITY_LOCKED_BY_JOB]:
    "Wait for the running job to finish, or cancel it from Jobs.",
  [ApiCode.BULK_JOB_EXPRESSION_INVALID]:
    "Fix the type / column mismatch in your expression and retry.",
  [ApiCode.BULK_JOB_KEY_FIELD_INVALID]:
    "Use a wide-column name (e.g. `c_id`) listed for the source entity in `## Available Data` or `_meta_columns`. Do not invent friendly names.",
  [ApiCode.BULK_JOB_KEY_FIELD_REQUIRED]:
    "Pass the source column whose values match the other entity's records (its `source_id`).",
  [ApiCode.BULK_JOB_KEY_FIELD_NOT_ALLOWED]: "Leave out keyField.",
  [ApiCode.BULK_JOB_MATCH_TARGET_INVALID]:
    "Give one `matchBy` entry per target you write to, and none for the source entity.",
  [ApiCode.BULK_JOB_MATCH_COLUMN_INVALID]:
    "Use a wide-column name the target lists in `station_context` (e.g. `c_loan`).",
  [ApiCode.BULK_JOB_MATCH_COLUMN_TYPE]: "Match by a text or number column.",
  [ApiCode.BULK_JOB_MATCH_COLUMN_WRITTEN]:
    "Match by a column you aren't writing, or leave that column out of the writes.",
  [ApiCode.BULK_JOB_MAX_RECORDS_EXCEEDED]:
    "Split the operation with a WHERE filter on the source.",
  [ApiCode.BULK_JOB_BATCH_TIMEOUT]:
    "Try a smaller batchSize, or simplify the expression.",
  [ApiCode.BULK_JOB_CANCELLED]:
    "Re-run the job to finish; already-committed records are idempotent.",
  [ApiCode.MAP_SPEC_INVALID]:
    "Fix the MapSpec and retry: 1–8 layers; polygons/lines need a geometryColumn (not a lat/lng pair); style values are literals or well-formed MapLibre expressions.",
  [ApiCode.BULK_JOB_PARTIAL_FAILURE]:
    "Inspect the failed records' source ids and retry, or accept the partial.",
  [ApiCode.BULK_TRANSFORM_KEY_MISSING]:
    "Give the record a key value, then retry it. Until then it can't be matched to a record in the other entity.",
  [ApiCode.BULK_TRANSFORM_KEY_INVALID]:
    "Correct the record's key to a number, or match by a text column instead.",
  [ApiCode.READ_HANDLE_EXPIRED]:
    "Re-run the original query to refresh the chart's data.",
  [ApiCode.READ_STREAM_INTERRUPTED]: "Reload to refetch the cached snapshot.",
  [ApiCode.VIZ_WIDGET_NOT_FOUND]:
    "That visualization widget wasn't found, or isn't available to your organization.",
  [ApiCode.PORTAL_TURN_IN_PROGRESS]:
    "Wait for the current reply to finish, then send again.",
  [ApiCode.PORTAL_TURN_NOT_RUNNING]:
    "The answer has already finished; reload the portal to see it.",
  [ApiCode.PORTAL_TURN_CANCEL_UNAVAILABLE]: "Try cancelling again in a moment.",
  [ApiCode.PORTAL_RESULT_NOT_REEXECUTABLE]:
    "Re-run the prompt and pin the new result.",
  [ApiCode.PORTAL_RESULT_SOURCE_DELETED]:
    "Delete this pin, or pin the view or entity again if it's re-created.",
  [ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST]:
    "Re-run the prompt and pin the result again with someone who can see this data, or restore their access.",
  [ApiCode.PORTAL_RESULT_SOURCES_UNRESOLVED]:
    "Run the pin with someone's access who can still read every view it uses, then switch it to each viewer.",
  [ApiCode.PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER]:
    "Choose a group you belong to, or ask someone in that group to change it.",
  [ApiCode.PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER]:
    "Ask for read access to the views listed, or choose a group that reads only what you can.",
  [ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED]:
    "Choose whose access this pin runs with: yours, another group's, or each viewer's own.",
  [ApiCode.VIZ_WIDGET_NOT_REFRESHABLE]:
    "This chart can't be refreshed: it predates live refresh, or its query no longer matches the data the user can see (#727). Re-run the prompt to regenerate it with current data.",
  [ApiCode.VIZ_WIDGET_DATA_UNAVAILABLE]:
    "Ask for access to the view this result reads, or ask again for a result built from the data you can see now.",
  [ApiCode.VIZ_REFRESH_RATE_LIMITED]:
    "Too many refreshes in a short window. Wait a moment and try again.",
  [ApiCode.API_RATE_LIMITED]: "Too many requests. Wait a moment and try again.",
  [ApiCode.PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED]:
    "Table pages are loading too quickly. Wait a moment and try the page again.",
  [ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID]:
    "Go back to the table's first page and page on from there.",
  [ApiCode.MAP_TILE_BUSY]:
    "The map server is busy. Tiles retry automatically after a short pause.",
  [ApiCode.MAP_TILE_RATE_LIMITED]:
    "Map tiles are loading too quickly. They load again when you pan or zoom after a short pause.",
  [ApiCode.DB_ADMISSION_TIMEOUT]:
    "The service is busy and your request was not applied. Wait a moment and try again.",
  [ApiCode.PORTAL_SQL_TIMEOUT]:
    "Query exceeded 30s. Try a tighter WHERE filter, a tighter date range, or aggregating the source.",
  [ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED]:
    "This query is expensive and must run as an async job. Tell the user it'll run in the background, then retry with `acknowledgeCost: true` AFTER they reply.",
  [ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID]:
    "Server rejected the acknowledgement. Either no prior escalation exists for this exact query (call without `acknowledgeCost` first), or the user hasn't replied since the rejection (wait for their message, then retry).",
  [ApiCode.SQL_QUERY_JOB_CANCELLED]:
    "Re-run the query to finish; the scan is read-only and idempotent.",
  [ApiCode.SQL_QUERY_JOB_FAILED]:
    "The background scan failed. Fix the SQL or narrow the query, then retry.",
  [ApiCode.SQL_QUERY_JOB_TIMED_OUT]:
    "Tell the user the query was cancelled. If it never started, the organization's other queries were busy: retry shortly. If it ran, narrow the query, then retry.",
  [ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID]:
    "Server rejected the acknowledgement. Either no prior cost rejection exists for this exact operation (call without `acknowledgeCost` first), or the user hasn't replied since the rejection (wait for their message, then retry).",
  [ApiCode.BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE]:
    "The tool exists but isn't bulk-dispatchable. Add a `bulkDispatch` metadata block to its toolpack descriptor.",
  [ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED]:
    "This operation calls a costly tool. Confirm with the user, then retry with `acknowledgeCost: true`.",
  [ApiCode.GEOCODE_PROVIDER_UNAVAILABLE]:
    "The geocoding provider is unreachable right now. Relay this to the user and retry later — do not invent coordinates.",
  [ApiCode.GEOCODE_ADDRESS_UNRESOLVED]:
    "The provider found no match for that address or coordinate. Ask the user to refine it — do not invent coordinates.",
  [ApiCode.GEOCODE_WRITE_FAILED]:
    "The address was geocoded but saving it to the record failed. Relay this to the user; retrying the job may succeed.",
  [ApiCode.BULK_DISPATCH_TOO_MANY_IDS]:
    "Too many ids in one request. Split into multiple calls of ≤ 1000 ids each.",
  [ApiCode.COMPUTE_INPUT_TOO_LARGE]:
    "Too many rows for an in-memory compute. Pre-aggregate or sample in SQL — a `GROUP BY` rollup, `… LIMIT n`, or an aggregate `sql_query` — then pass the smaller result.",
  [ApiCode.COMPUTE_OUTPUT_TOO_LARGE]:
    "The tool's output exceeded its inline limit and it is declared to error rather than stage a handle. Narrow the result (aggregate or filter the source) so it fits inline.",
  [ApiCode.WEBHOOK_READ_TOKEN_INVALID]:
    "The read/write token is unknown. Use the `readToken` from the call body's `source` grant, sent as `Authorization: Bearer <token>`.",
  [ApiCode.WEBHOOK_READ_TOKEN_EXPIRED]:
    "The token has expired or the tool call already settled. Tokens are valid only for the duration of the originating webhook call.",
  [ApiCode.WEBHOOK_HANDLE_SCOPE_MISMATCH]:
    "The token is scoped to a different handle, org, or mode. Read with the read token against the granted handle only.",
  [ApiCode.WEBHOOK_RESULT_HANDLE_INVALID]:
    "The returned `resultHandle` doesn't resolve. Stage output via the write endpoint and return the handle it issued.",
};
