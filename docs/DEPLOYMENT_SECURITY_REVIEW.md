# Deployment Security Review

The residency counterpart to the SaaS security posture (the 🛡️ **Security & Compliance** artifact). A residency install runs on the **client's own infrastructure**, so before one ships, its data-egress vectors and deployment posture need an explicit, documented, signed-off decision with the client's security team. This is the review record for that.

**How to use it.** Copy sections 1–4 below into a per-engagement record and complete every field with the client; §5 lists the controls the application enforces itself, for reference. Sign it off before the install ships. Per-client signed records live **with the engagement, not in this repo** — the one exception is the **SaaS baseline** at the end, which is filled for our own deployment (the "client" is us) and doubles as the worked example.

**What this is not.** It is not the SaaS security posture itself (that is the Security & Compliance artifact + the Security & Enterprise Readiness epic #578 + least-privilege IAM #397), and it is not the customer-facing **subprocessor list / DPA** we publish to *our* SaaS customers (a commercial/legal artifact — we are the processor there).

The egress facts are code-derived and drift with the code; keep this doc in sync (the env vars and tools cited are the source of truth).

---

## 1 — Egress decision

Every network call a deployment makes to a host outside its own boundary, server side and in the user's browser. Record the decision per vector: **on** · **self-host / proxy** · **in-cluster** (an AI model the install serves itself, #1176) · **drop**. Most vectors are opt-in via an env var (an absent key disables the tool or connector) and the agent tools are additionally gated by toolpack/tier entitlement (`packages/core/src/registries/builtin-toolpacks.ts`, #214). The ones marked **always** have no switch today.

**Server side (the API container):**

| Vector | Control | Data sent | Provider (default) | Decision |
|---|---|---|---|---|
| LLM — agent loop (role `agent`) | `AI_CONNECTIONS` + `AI_MODEL_CATALOG` (Helm `ai.*`, #1176; `apps/api/src/config/ai-catalog.config.ts`, adapters in `apps/api/src/services/ai-providers/`): unset = the built-in Anthropic catalog on `ANTHROPIC_API_KEY`, with `ANTHROPIC_BASE_URL` (#567) empty = Anthropic direct, set = a proxy; set = each role's calls go to the connection its model is on and nowhere else. `AI_MODEL_AGENT` picks the role's model from the catalog (#1172) | Everything the agent reads in a portal session: the prompt, station context and tool results, **including record values** (capped per result, #726). The tool definitions and system prompt are **cached at the provider for up to 1 hour** (on a provider that caches), and the conversation so far for 5 minutes (#1226), unless `AI_PROMPT_CACHING=off` | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — chart code generation (`visualize_d3`, role `chart_codegen`) | same, plus `AI_MODEL_CHART_CODEGEN` | The result's column schema and **up to 10 sample rows** (`apps/api/src/tools/visualize-d3.tool.ts`). Only the fixed system prompt is cached, for 5 minutes, unless `AI_PROMPT_CACHING=off` | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — spreadsheet interpret (file upload, Google Sheets, Excel; role `spreadsheet_interpret`) | same, plus `AI_MODEL_SPREADSHEET_INTERPRET` (`apps/api/src/services/spreadsheet-parsing-llm.service.ts`) | Header labels and **sample cell values** per candidate column (`packages/spreadsheet-parsing/src/interpret/llm/prompt.ts`) | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — REST column classifier (role `api_field_classifier`) | same, plus `AI_MODEL_API_FIELD_CLASSIFIER` (`apps/api/src/adapters/rest-api/classifier.ai.ts`) | Field names, heuristic types and **truncated sample values** from the endpoint's response (`classifier.prompt.ts`) | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — REST transform suggester (role `api_transform_suggester`) | same, plus `AI_MODEL_API_TRANSFORM_SUGGESTER` (`apps/api/src/adapters/rest-api/jsonata-suggest.ai.ts`) | **A sample of the endpoint's response body** and the author's description | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — curated-view SQL filter suggester (#644, role `view_filter_suggester`) | same, plus `AI_MODEL_VIEW_FILTER_SUGGESTER` (`apps/api/src/services/curated-view-filter-suggest.ai.ts`); reachable only on a tier with `advancedViewFilters` | Column keys and types, top-level key names of JSON columns (from up to 20 rows) and the author's description — **never a record value** | Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint | `on / self-host / in-cluster / drop` |
| LLM — an organization's own provider account (#1181, any of the six roles) | `AI_BYO_POLICY` (Helm `ai.byoPolicy.*`): unset = **off** (the default), so no organization can save an account; set = `{enabled, connectionTypes}`, the connection types an organization may bring its own account for. Also gated per organization by the tier's `byoModelCredentials` (Plus and above) and per role by the org's choice in Settings. **No endpoint an organization enters**: an org account reaches only the provider's public API, or the endpoint the operator declares for that connection type (epic Decision 6) | The same data each role sends today (rows above), sent on **the organization's key** for the roles it moved onto its account, plus one small test call per key save and per role move. Nothing on these roles is sent to the platform's provider instead: a refused key pauses the role (fail closed) | The organization's provider, among the allowed types: Anthropic, OpenAI, Amazon Bedrock, Azure OpenAI, Google Vertex AI | `on (per type) / drop` |
| Web search (`web_search`) | `TAVILY_API_KEY` (`apps/api/src/tools/web-search.tool.ts`) — absent = tool unavailable | The agent's search query | Tavily | `on / drop` |
| Geocoding (`geocode`, `reverse_geocode`, `bulk_geocode_records`) | `GEOCODING_API_KEY` (`apps/api/src/services/geocoding/mapbox.ts`) — absent = tools unavailable | Addresses / coordinates | Mapbox | `on / self-hosted geocoder / drop` |
| Google Sheets connector | `GOOGLE_OAUTH_*`, `GOOGLE_PICKER_API_KEY` (`google-auth.service.ts`, `google-sheets-connector.service.ts`) — absent = connector unavailable | OAuth tokens; reads the sheets the user picks | Google | `on / drop` |
| Excel (OneDrive) connector | `MICROSOFT_OAUTH_*` (`microsoft-auth.service.ts`, `microsoft-graph.service.ts`) — absent = connector unavailable | OAuth tokens; reads the workbooks the user picks | Microsoft | `on / drop` |
| REST API connector | Per connection: the customer configures the base URL (`apps/api/src/adapters/rest-api/fetch.util.ts`); every connection is checked for a public address at connect time, and redirects are followed through at most 5 checked hops without auth headers across origins (`apps/api/src/utils/guarded-fetch.util.ts`, #931) | Whatever the connection's requests carry (auth headers, query params) to **a host the customer names** | Customer-chosen | `on / drop` (allow-list per connection) |
| Custom webhook toolpacks | Per registration: schema / runtime URLs, checked statically at registration (`packages/core/src/utils/toolpack-url-safety.util.ts`) and on every connection at connect time, with redirects refused (`apps/api/src/utils/guarded-fetch.util.ts`, #931); ports 80 and 443 only, refused at registration and on every connection (#1163) | Tool input, and for bounded/streaming tools the records or a staged-read handle (`apps/api/src/tools/webhook.tool.ts`) to **a host the org registers** | Customer-chosen | `on / drop` |
| Entitlement — AWS Marketplace | `AWS_MARKETPLACE_PRODUCT_CODE` / `AWS_MARKETPLACE_REGION` (`apps/api/src/services/marketplace.service.ts`, #568); inbound SNS to `/api/webhooks/aws-marketplace`, whose signature check fetches AWS's signing certificate, and whose subscription confirmation fetches the AWS-signed `SubscribeURL` with a plain `fetch` after the signature verifies (`webhook.router.ts`) | Customer identifier → entitlement read. **The Entitlement Service is us-east-1 only**, so this is a cross-region call for an install in any other region | AWS | `on / drop` |
| Identity — Auth0 (SaaS) | `AUTH0_*` (`apps/api/src/services/auth0.service.ts`); a residency install validates the customer's own OIDC issuer instead (`OIDC_ISSUER`, #607) | Token validation, userinfo | Auth0 / customer IdP | `on` |
| Site rebuild trigger | `GITHUB_DISPATCH_TOKEN` (`apps/api/src/services/rebuild-dispatch.service.ts`) | A `repository_dispatch` with no customer data | GitHub | `on / drop` (SaaS only) |
| Email — invitations and organization-ready (#1184) | `EMAIL_PROVIDER` (`apps/api/src/services/mailer.service.ts`): `off` (the default) = no email, the inviter shares the link; `smtp` = the operator's own relay (`SMTP_HOST`/`SMTP_PORT`, Helm `email.smtp.*` + an `extraEgress` entry for its port); `ses` = Amazon SES (`SES_REGION`, `SES_CONFIGURATION_SET`) | The invitee's address, the org's and inviter's names, the role, and **the one-time invitation link** (organization-ready: the owner's address and a sign-in link, no token). With `SIGNUP_ALERT_EMAIL` set (#1230; Helm `email.signupAlertEmail`, default off), a self-serve sign-up that creates a new organization also sends the owner's name and email, the organization's name and id, the time and the tier to that one operator-chosen address | Amazon SES / the operator's relay | `on (relay / ses) / drop` |
| Email bounce intake (SES only) | `SES_EVENTS_TOPIC_ARN`; inbound SNS to `/api/webhooks/ses` (404 when unset), whose signature check fetches AWS's signing certificate and whose subscription confirmation fetches a `SubscribeURL` on `sns.<region>.amazonaws.com` only (`webhook.router.ts`) | Inbound: bounce/complaint notices keyed by message id. Outbound: the certificate fetch, no customer data | AWS | `on / drop` |

**Browser side (the user's browser loading the web app):**

| Vector | Control | Data sent | Provider (default) | Decision |
|---|---|---|---|---|
| Map basemap tiles | `BASEMAP_MODE` in the web runtime config (Helm `web.basemap.mode`, #910; resolved in `apps/web/src/modules/MapWidget/utils/map-config.util.ts`): `none` = no tile requests (the chart default), `custom` = the operator's tile server (`BASEMAP_STYLE_URL`), `default` = CARTO + OSM (the image default, SaaS). Overrides any basemap a map spec names | The viewer's IP and map viewport; no records | CARTO, OpenStreetMap Foundation (`default` only) | `on / self-host / drop` |
| Sign-in | `VITE_AUTH0_*` (SaaS) or the residency runtime OIDC config (#607) | The sign-in flow | Auth0 / customer IdP | `on` |
| Google Picker | `GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_PICKER_API_KEY` + `GOOGLE_CLOUD_PROJECT_NUMBER`, served to the browser by `/api/connector-config` (#580), which serves none of them unless all three are set; only when a user connects Google Sheets | The picker session | Google | `on / drop` |

> A residency install can withhold an entire toolpack (via tier entitlement) so its tools never appear, independent of the key. `apps/api/src/__tests__/subprocessor-egress-parity.test.ts` and `apps/web/src/__tests__/subprocessor-browser-egress.guard.test.ts` fail CI on an env var or browser host that isn't classified, so a new vector forces this table to be revisited.

## 2 — Subprocessor DPA

Any provider above that is **enabled** processes data on the deployment's behalf and must be documented as a subprocessor, with its data-handling posture on record.

| Subprocessor | Engaged when | Data-handling posture to record |
|---|---|---|
| **Anthropic** | Any LLM vector on with the built-in catalog, or a catalog entry on an `anthropic` connection (not when `ANTHROPIC_BASE_URL` points at a self-hosted model) — note that four of the six callers send record or sample values | No training on API data, retention per Anthropic's standard commercial API terms (there is **no** zero-data-retention agreement) — attach/cite the current DPA. Prompt caching (#1226) keeps the agent's prompt prefix for up to 1 hour and the chart codegen system prompt for 5 minutes, isolated per Anthropic workspace and never shared across organizations; `AI_PROMPT_CACHING=off` disables it. |
| **The operator's AI providers** (#1176) | A catalog entry on a `bedrock`, `azure`, `vertex`, `openai` or external `openai-compatible` connection. An in-cluster endpoint is inside the boundary and is no subprocessor | Record each provider the catalog names, its region, and its retention and training terms (AWS, Microsoft, Google or OpenAI agreement). The boot log lists every connection's type. Bedrock and Vertex use the pod's cloud identity unless a connection names key variables; connections never hold a secret. A connection's `baseURL` is operator-set and bypasses the guard that limits organization-entered URLs to public hosts on 80/443, so the operator pins what it points at (and the model behind it: the API refuses moving aliases it recognises, not an in-cluster server's name). Bedrock caches the prompt prefix at its default TTL only; OpenAI-compatible servers receive no cache markers |
| **Tavily** | `web_search` enabled | Query egress; cite Tavily's DPA/retention terms. |
| **Mapbox** | geocode tools enabled | Address/coordinate egress; cite Mapbox's DPA. |
| **Google** | Google Sheets connector enabled | OAuth + the sheets users connect; cite Google's DPA. |
| **Microsoft** | Excel (OneDrive) connector enabled | OAuth + the workbooks users connect; cite Microsoft's DPA. |
| **CARTO**, **OpenStreetMap Foundation** | Basemap mode `default` (browser basemaps) | Viewer IP + viewport, no records; cite their terms. |
| **AWS (Marketplace)** | Marketplace entitlement enabled | Customer identifier only; covered by the AWS agreement. |
| **AWS (SES)** | `EMAIL_PROVIDER=ses` | Invitee addresses and invitation links, and new owners' names and addresses in the sign-up alert to our own inbox; covered by the AWS agreement. An `smtp` relay is the operator's own, not our subprocessor. |
| Customer-chosen hosts (REST connections, webhook toolpacks) | Per connection / registration | Not our subprocessor — the customer names the host; record the allow-list. |
| Hosting/infra | always | The client's own cloud (residency) — not our subprocessor. |

> **The hosted service's public list** is `SUBPROCESSORS` in `packages/core/src/content/subprocessors.util.ts`, rendered on the marketing site's `/security/` and privacy pages (#613), and held to the code by the two parity tests above.

## 3 — Telemetry policy

The application ships **no third-party telemetry/analytics** by default (no PostHog/Sentry/etc.; verified in the codebase). Record: **none** — or, if the client enables an opt-in channel, pin exactly what it may carry (no record content, no PII; operational metrics only).

| Item | Decision |
|---|---|
| Telemetry channel | `none (default) / opt-in — scope: <what it may carry>` |

## 4 — Deployment security checklist

The client-owned controls around the install. The chart (`deploy/helm/portalai`) is the least-privilege surface they review.

| Control | Record |
|---|---|
| Encryption at rest | Client's KMS / disk encryption for the DB, object store, Redis. |
| Encryption in transit | Whether Postgres connections require TLS (the app does not force it — record the server-side setting); Redis over `rediss://` with the chart's `redis.external.tls.caSecret` for a private CA (#852); TLS at the ingress (`ingress.tls`). |
| Identity provider | Client OIDC/SSO issuer (residency runtime OIDC, #607) — issuer, audience, client id (`oidc.*` in the chart). |
| Network egress rules | Egress allow-list matching the §1 decision — server and browser rows separately (a browser allow-list is the customer's proxy, not the cluster's). **Helm:** record the `networkPolicy.egress.enabled` decision (off by default, #1163) and, when on, every `extraEgress` entry (an `ANTHROPIC_BASE_URL` proxy, an in-cluster model server from `ai.connections` such as vLLM on 8000, an OIDC issuer, an SMTP relay (#1184) or an object store on a port the policy doesn't derive); it needs a CNI that enforces `NetworkPolicy`. The app holds org-supplied URLs to ports 80 and 443 either way. Record the basemap mode (`web.basemap.mode`) and, for `custom`, the tile host the browsers will reach. Note the AWS Marketplace row is us-east-1 regardless of install region. |
| Least-privilege | Chart `podSecurityContext` (non-root), resource requests/limits, secrets via `existingSecret`, no cluster-admin. |
| Data residency | Confirm all bundled/external data deps (PostGIS, Redis, S3-compatible object storage, and the bundled Keycloak if used) sit in the client's region/boundary, and which §1 vectors (if any) are allowed to leave it. |
| Image provenance | The API image is Trivy-gated, SBOM-attested and cosign-signed (`docs/SUPPLY_CHAIN.md`); verify the digest before mirroring. The web image is gated the same way, per platform (#909). |
| Agent SQL boundary | Agent-authored SQL (`sql_query`, `display_entity_records`, `visualize_*`, analytics pushdowns, map tiles/dissolve, `transform_entity_records` fragments) is gated by **Postgres's own parser** (`libpg-query`): a single `SELECT` over only the caller's granted curated views (+ `_meta_*`), allowlisted functions, no schema-qualified names, no role/GUC changes (#660). Behind the gate, Postgres enforces it: agent SQL runs under the **restricted reader role** (`PORTAL_SQL_READER_ROLE`, migration `0118`), which can read only the session's temp views (#660 PR 2). Record that the API logged `portal-sql.reader-role-ok` at boot; with the role missing or over-privileged the SQL tools refuse (`PORTAL_SQL_UNAVAILABLE`) rather than run with the app user's privileges. |

## 5 — Application-level controls (reference)

Controls the application enforces in code, the same on every deployment. Nothing to decide here; cite them in the client's record.

| Control | Enforced by |
|---|---|
| Every route authorizes server-side, including reads and SSE; an unreadable object answers 404 | `apps/api/src/__tests__/config/route-authorization.map.ts` (guard test fails CI on an unclassified route), `ObjectAccessService` (#685, #692, #713) |
| Objects-and-parts permissions: records and field mappings follow their entity's permission; per-object grants and sharing | `PermissionService`, `ObjectCapabilitiesService`, `ParentAccessService` (#598–#630, #829) |
| A 500 never returns the caught error's message | `HttpService.error` (#687) |
| SSE bearer tokens are kept out of request logs | #728 |
| Job errors record no SQL, params or row values; job payloads are returned only to their creator or a caller with job control | #719, `JobPayloadRedactionService` (#692) |
| No NUL characters reach storage: refused at the request boundary, stripped on ingest | `reject-nul.middleware.ts`, `stripNulDeep` (#805) |
| Request bodies are strict (unknown keys are a 400); non-JSON bodies are a 415 | `json-body-only.middleware.ts`, `invalidPayload` (#745, #775) |
| Agent SQL runs under the restricted reader role | `portal-sql-reader-role.service.ts` (#660) |
| An organization's AI provider keys: AES-256-GCM, each bound to its organization and row by authenticated data (a row copied to another organization doesn't decrypt), under a versioned key ring (`ENCRYPTION_KEY_VERSION`, `ENCRYPTION_KEYS_PREVIOUS`) so the key can be rotated without losing stored secrets; never returned (responses carry a masked hint), scrubbed from errors and logs before they're recorded, absent from audit entries; each org's calls use a client built from its own key and never shared | `crypto.util.ts`, `organization-ai-credentials.repository.ts`, `OrgClientCache`, `secret-redaction.util.ts`; `secret-leak` and `org-credential-isolation` integration tests (#1181) |
| Tool spend is server-enforced and refusals are typed results | `CostGateService` (#169, #811) |

## Sign-off

- [ ] Sections 1–4 completed with the client's security team
- [ ] Subprocessor postures attached/cited
- Reviewed by: `<client security contact>` · `<our contact>` · Date: `<date>`

---

## Completed record — SaaS baseline (`portalsai.io`, on our AWS)

Our own SaaS deployment run through the same review — the "client" is us. Doubles as the worked example. SaaS runs on **ECS/Fargate + RDS + S3** (not the Helm chart), so the least-privilege row maps to the ECS task role. Items not verifiable from the repo are marked `confirm`.

**§1 — Egress.**

| Vector | Decision | Basis |
|---|---|---|
| LLM (all six callers) | **On — Anthropic direct** (`AI_CONNECTIONS` / `AI_MODEL_CATALOG` unset, so the built-in Anthropic catalog; `ANTHROPIC_BASE_URL` unset in prod — `confirm` via `portalops vars get ANTHROPIC_BASE_URL --env prod`) | Agent loop, chart codegen, spreadsheet interpret, REST classifier and transform suggester (these send record or sample values), view-filter suggester (no values). Prompt caching **on** (`AI_PROMPT_CACHING` unset) |
| LLM — organizations' own provider accounts | **On — Anthropic only** (`AI_BYO_POLICY` = `{"enabled":true,"connectionTypes":["anthropic"]}` in `infra/cloudformation/backend.yml`), for organizations whose tier has `byoModelCredentials` (Plus and above). Same egress as the platform's LLM vector (the same Anthropic endpoint), on each organization's own key and under its own agreement with Anthropic (`ORG_PROVIDER_NOT_SUBPROCESSOR_NOTE`, pending legal review); no endpoint an organization enters. Another provider needs own-account-only entries in a hosted catalog and its connection before it's added | #1181; epic Decisions 5, 6 and 10 |
| Web search | **On — Tavily** (`TAVILY_API_KEY` set — `confirm`) | `web_search` toolpack shipped |
| Geocoding | **On** (`GEOCODING_API_KEY` set — `confirm`) | GIS toolpack shipped |
| Google / Microsoft connectors | **On** | Shipped connectors; only for sources a customer connects |
| REST connections, webhook toolpacks | **On** — customer-named hosts | Both checked for a public address and for port 80 or 443 on every connection (`guarded-fetch.util.ts`, #931, #1163), and for the port when submitted; toolpacks refuse redirects, REST follows at most 5 checked hops |
| AWS Marketplace | **On** — same region (us-east-1) | Marketplace listing (#568) |
| Site rebuild trigger | **On** — GitHub `repository_dispatch` | No customer data |
| Email | **On — Amazon SES**, same account and region (`EmailProvider=ses` in both deploy workflows; sending domain `mail.portalsai.io`, DKIM + SPF + DMARC in `dns-email.yml`) | Invitation and organization-ready emails (#1184), and the sign-up alert to `admin@portalsai.io` (`SIGNUP_ALERT_EMAIL`, SSM `signup-alert-email`, #1230). The task role may send only from `invitations@mail.portalsai.io`; bounces and complaints come back over SNS to `/api/webhooks/ses` |
| Browser basemaps | **On** — CARTO / OSM (`BASEMAP_MODE=default`, the image default) | Viewer IP + viewport |

**§2 — Subprocessors:** the ten in `SUBPROCESSORS` (published at `/security/#subprocessors`): **AWS** (hosting, and delivery of invitation and account emails, including the sign-up alert to our own inbox — our own account), **Auth0** (identity), **Stripe** (billing), **Google** and **Microsoft** (only for sources a customer connects), **Anthropic** (LLM), **Tavily** (web search), **Mapbox** (geocoding), and two the viewer's **browser** reaches directly — **CARTO** (default map basemap tiles) and the **OpenStreetMap Foundation** (OSM basemap tiles), each receiving the viewer's IP and map viewport, no records. Anthropic: no training on API data, standard commercial API retention — **no** zero-data-retention agreement. `confirm current DPA on file` for each.

**§3 — Telemetry:** **None.** No third-party telemetry/analytics in the app (verified). App logs are Pino → CloudWatch within our account; no external analytics egress.

**§4 — Deployment checklist:**

| Control | SaaS baseline |
|---|---|
| Encryption at rest | **RDS `StorageEncrypted: true`** (`infra/cloudformation/database.yml`); **S3 `SSEAlgorithm: AES256`** on the upload/site/frontend buckets (`infra/cloudformation/{site,frontend,backend}.yml`); **ElastiCache `AtRestEncryptionEnabled: true`** on the encrypted replication group (`infra/cloudformation/cache.yml`, #852), the only cache the templates define (`portalai-${Environment}-tls`; #872 removed the plaintext one); app-level `ENCRYPTION_KEY` encrypts `connector_instances.credentials`, toolpack auth headers and organizations' AI provider keys (`organization_ai_credentials`, bound to their organization and row, #1181), with `ENCRYPTION_KEYS_PREVIOUS` keeping older keys readable through a rotation (`docs/PROD_PROVISIONING.runbook.md`). |
| Encryption in transit | **ElastiCache `TransitEncryptionMode: required`**, reached over `rediss://` (`infra/cloudformation/{cache,backend}.yml`, #852); CloudFront (`site.yml`, `frontend.yml`) and the ALB (`backend.yml`) redirect HTTP to HTTPS. Postgres TLS is not enforced by the templates or the client config — `confirm` the RDS parameter group. |
| Identity provider | **Auth0** — prod tenant, audience `https://api.portalsai.io` (`apps/api/src/environment.ts`, `docs/PROD_PROVISIONING.runbook.md`). |
| Network egress | Server: the §2 subprocessors' endpoints (Anthropic, Tavily, Mapbox, Auth0, Stripe, Google, Microsoft, Amazon SES) plus customer-hosted webhook toolpack endpoints; no telemetry egress. Browser: Auth0, Google's picker, and CARTO / OpenStreetMap basemap tiles (or a basemap URL a map spec names; under `BASEMAP_MODE` `custom` or `none` no spec can name one). **Security-group egress is declared (#1163):** the API task group (the service, its workers and every one-off task) allows only TCP 443 and 80 out, TCP 5432 to the database's security group and the Redis TLS port to the cache's; the bastion allows TCP 443 (SSM) and 5432 to the database. Nothing else leaves, and `deploy-parity.test.ts` pins both and requires every security group to declare its egress or be exempt with a reason (RDS, ElastiCache, ALB). The app adds the port rule for org URLs (`guarded-fetch.util.ts`, `allowed-port.util.ts`). Hostname-level filtering is not in place: customer-named hosts can't be a static list. |
| Least-privilege | ECS `TaskRole` (app perms) + `TaskExecutionRole` (pull/secrets), separate roles (`infra/cloudformation/backend.yml`). Container runs **non-root** (`USER node`, `apps/api/Dockerfile`; Helm `runAsNonRoot`) — shipped by #571. CI deploys through scoped GitHub-OIDC roles (`github-cicd-deploy-{dev,prod}`) with **no `AdministratorAccess`** (#397, #876); operators use assumed read/write roles, with prod write MFA-gated; the break-glass `Admin` group is MFA-required (#878). Defined in `infra/cloudformation/iam.yml`; runbook in `docs/AWS_CLI_OPS.md`. |
| Data residency | Single region: **us-east-1** (our AWS account). |
| Upload retention | Uploads are transient: the API deletes an upload's object when its import commits, and a sweep (at API startup and hourly) deletes uploads left uncommitted for 24 h. The versioned upload bucket's **lifecycle rules** (`UploadBucket` in `infra/cloudformation/backend.yml`, #1198) remove a deleted object's last version **1 day** after the delete and expire any current object after **7 days**, so no upload is kept more than **about 8 days**; S3 applies lifecycle actions asynchronously, usually within a day of them falling due. The **S3 server access logs** of the upload bucket (`portalai-<env>-uploads-access-logs`, #1202) and of the web app and site buckets (`<subdomain>.portalsai.io-access-logs`, #1203), each delivered through a bucket policy for `logging.s3.amazonaws.com` scoped to its source bucket, are kept **90 days**. CloudFront viewer logging is off. |
| Agent SQL boundary | **App-level AST gate on every agent SQL path** (#660 PR 1 — `apps/api/src/services/portal-sql-parse.util.ts`, `portal-sql-validation.util.ts`): caller's session views only, function allowlist, `DISCARD TEMP` per session, pinned map pipelines re-validated each run, transform fragments limited to the source row. **DB-level enforcement (#660 PR 2):** agent SQL, map tiles and dissolve run under the NOLOGIN reader role, granted SELECT on the session's temp views only (`portal-sql-reader-role.service.ts`); the SQL tools refuse (`PORTAL_SQL_UNAVAILABLE`) if the role is missing or over-privileged. Stored curated-view SQL filters (#644) go through the same AST gate on save and on every render, and run as the reader role on every read (agent session, records list, identity lookup, preview): the view is `security_invoker` over a server-built source view, and the reader holds column-level SELECT on that source only, so a fragment can't reach another relation even past the gate. Confirm `portal-sql.reader-role-ok` in the app-dev and prod API logs after deploy. Before #660 a member could read other orgs' physical tables through agent SQL; the read-only scan of pipelines stored before the gate (`apps/api/src/scripts/scan-pinned-pipelines.ts`, #665) ran against prod on 2026-10-26 and found no cross-org reads. |

**Sign-off (SaaS baseline):** reviewed by `<our security owner>` · Date `<date>` — the `confirm`/`in progress` items above are the open action list.
