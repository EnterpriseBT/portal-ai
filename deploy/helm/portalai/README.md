# Portals AI Helm chart

Installs the whole application — the API, the standalone web SPA, and its data
dependencies — as **one Helm release**, for the full-residency (self-hosted)
deployment (#566). It is **additive**: the SaaS deployment (ECS + S3/CloudFront)
is untouched.

Data dependencies (PostgreSQL/PostGIS, Redis, S3-compatible object storage)
are **bundled by default** for evaluation and **disable-able to managed
endpoints** for production. The bundled deps are this chart's own single-replica
StatefulSets on maintained upstream images (#946): `imresamu/postgis`,
`redis`, `chrislusf/seaweedfs` (SeaweedFS, for S3) and, optionally,
`quay.io/keycloak/keycloak` as the OIDC issuer. The chart has no subchart
dependencies, so there is no `helm dependency build` step.

## Prerequisites

- Kubernetes 1.25+ and Helm 3.8+.
- The `portalai-api` and `portalai-web` images (built by the deploy pipeline)
  reachable from the cluster — mirror them into your registry and set
  `image.api.*` / `image.web.*`.
- **External PostgreSQL only:** the DB user must be able to run
  `CREATE EXTENSION postgis` (migration `0076`). Managed PostGIS (e.g. RDS with
  the `postgis` extension enabled, or a superuser-run `CREATE EXTENSION`) is
  required — a plain Postgres without PostGIS fails migration.
  It must also be able to run `CREATE EXTENSION pg_trgm` (migration `0126`,
  #649; trigram indexes for curated-view search). pg_trgm is a trusted contrib
  extension, so the database owner can create it on any Postgres 13+ that ships
  contrib (RDS does); otherwise a superuser pre-creates it.

## Install

Bundled data deps (evaluation):

```bash
helm install portalai deploy/helm/portalai \
  --set image.api.repository=<registry>/portalai-api --set image.api.tag=<tag> \
  --set image.web.repository=<registry>/portalai-web --set image.web.tag=<tag>
```

External managed data deps (production):

```bash
helm install portalai deploy/helm/portalai \
  --set image.api.repository=<registry>/portalai-api --set image.api.tag=<tag> \
  --set image.web.repository=<registry>/portalai-web --set image.web.tag=<tag> \
  --set postgresql.enabled=false \
  --set postgresql.external.host=<db-host> \
  --set postgresql.external.password=<db-password> \
  --set redis.enabled=false \
  --set redis.external.url=rediss://<redis-host>:6379 \
  --set objectStorage.enabled=false \
  --set objectStorage.external.endpoint=https://<s3-endpoint> \
  -f my-secrets.yaml   # secrets: { ENCRYPTION_KEY: ..., ANTHROPIC_API_KEY: ..., ... }
```

The Redis URL's scheme is the TLS switch (#852): `rediss://` connects over TLS, `redis://` in the clear. A managed Redis with in-transit encryption needs `rediss://`. If its certificate is signed by a private CA, put the CA's PEM in a Secret and name it: `--set redis.external.tls.caSecret.name=<secret>` (key `ca.crt` by default). The API refuses to start with a CA set on a `redis://` URL.

## Local evaluation cluster

A full residency install on one machine: Docker Desktop's Kubernetes, the
bundled data deps, and the bundled Keycloak as the identity provider (#946).

**Why hostnames, not port-forwards.** The OIDC issuer and the object store
are each reached by the browser *and* by the API pods, under one URL: the
token's `iss` must match the issuer the API checks, and a presigned upload
URL's host is part of its signature. A port-forward gives the browser
`localhost:<port>`, which inside a pod is the pod itself. So each service gets
a `*.localhost` name: browsers resolve those to loopback and treat them as a
secure context (PKCE works over http), Docker Desktop publishes the ingress
controller's LoadBalancer on localhost:80, and a CoreDNS rewrite sends the
same names to the ingress controller inside the cluster.

1. **Cluster.** Docker Desktop → Settings → Kubernetes → enable. From this
   repo's devcontainer, which mounts the host's `~/.kube` read-only at
   `/root/.kube-host`, point a copy at the host's API server:
   ```bash
   mkdir -p ~/.kube
   sed 's#https://127.0.0.1:6443#https://kubernetes.docker.internal:6443#' \
     /root/.kube-host/config > ~/.kube/config
   kubectl get nodes
   ```
2. **Ingress controller (Traefik).**
   ```bash
   helm repo add traefik https://traefik.github.io/charts
   helm install traefik traefik/traefik --version 42.0.0 \
     -n traefik --create-namespace --wait
   ```
3. **In-cluster DNS.** Add this block to the CoreDNS Corefile, after
   `ready` (`kubectl -n kube-system edit cm coredns`), then
   `kubectl -n kube-system rollout restart deploy/coredns`:
   ```
   rewrite stop {
      name regex (.*\.)?portalai\.localhost\.$ traefik.traefik.svc.cluster.local.
      answer auto
   }
   ```
   Check from a pod:
   `kubectl run dns --rm -i --restart=Never --image=busybox:1.37 -- nslookup auth.portalai.localhost`
   should answer with Traefik's ClusterIP.
4. **Images.** Build both into Docker Desktop's image store, which the
   cluster uses directly (no registry):
   ```bash
   docker build -f apps/api/Dockerfile --build-arg BUILD_VERSION=<v> -t portalai-api:<v> .
   docker build -f apps/web/Dockerfile --build-arg BUILD_VERSION=<v> -t portalai-web:<v> .
   ```
5. **Install** with a values file like this, plus `secrets` holding
   `ENCRYPTION_KEY` and `OAUTH_STATE_SECRET` (`openssl rand -base64 32`
   each), and `ANTHROPIC_API_KEY` unless every AI role runs on your own
   models (step 7):
   ```yaml
   image:
     api: { repository: portalai-api, tag: "<v>", pullPolicy: Never }
     web: { repository: portalai-web, tag: "<v>", pullPolicy: Never }
   deployMode: residency
   ingress: { enabled: true, className: traefik, host: portalai.localhost }
   bundledIssuer: { enabled: true, host: auth.portalai.localhost }
   objectStorage: { publicHost: s3.portalai.localhost }
   ```
   ```bash
   helm install portalai deploy/helm/portalai -n portalai --create-namespace \
     -f local-values.yaml --wait
   ```
6. **Sign in.** Create a user at `http://auth.portalai.localhost/admin/`
   (realm `portalai`, email verified, a non-temporary password), then open
   `http://portalai.localhost`. The first user becomes the organization's
   owner; later users join it as members.
7. **Your own models (optional).** To run every AI feature on models you
   serve, add the [Ollama](#ollama) `ai:` block to the values file and
   `helm upgrade` with it.
8. **A plan for the organization.** A new organization starts on the
   `standard` plan, which limits daily agent turns and has no view filter
   suggestions. An install has no billing, so give it a plan of its own:
   port-forward the bundled Postgres
   (`kubectl -n portalai port-forward svc/portalai-postgresql 5433:5432`) and
   run the operator CLIs against it, since a `DATABASE_URL` in the shell wins
   over their own `.env` (the bundled database's default credentials below;
   use yours if you set `postgresql.auth`):
   ```bash
   export DATABASE_URL=postgresql://portalai:portalai@localhost:5433/portalai
   npx portalai org list --env local
   npx portalops tier create --env local --slug install --display-name "Install" \
     --visible-to-org <organization-id> --cta none \
     --advanced-view-filters true --custom-rbac true --yes
   npx portalai org set-tier <organization-id> install --env local --yes
   ```
   That plan has no limits and every built-in tool pack, plus SQL view filters
   with their suggester and custom roles. Leave either switch out (or pass
   `false`) to keep it off; `tier update --slug install` changes them later.
   [Checking that no model call leaves](#checking-that-no-model-call-leaves)
   shows how to confirm where the AI calls go.

A browser running *inside* the devcontainer (the Playwright MCP) resolves
`*.localhost` to the container itself. Forward the container's port 80 to the
host's (`host.docker.internal:80`) for it; a browser on the host needs nothing.

## Values reference

| Key | Default | Description |
|---|---|---|
| `image.api.repository` / `.tag` | `""` | API image (required). |
| `image.web.repository` / `.tag` | `""` | Web image (required). |
| `imagePullSecrets` | `[]` | Pull secrets for a private registry. |
| `deployMode` | `saas` | `saas` \| `residency`. Sets `DEPLOY_MODE` (API auth validator) and the web `config.js`. A residency install sets `residency` explicitly; the API then refuses to boot without `oidc.issuer`/`.audience` or with central Stripe credentials (`apps/api/src/config/deploy-mode.ts`). |
| `oidc.issuer` / `.audience` / `.clientId` | `""` | Customer OIDC identity (residency). Reaches the API validator and the web `config.js`. |
| `config` | `{}` | Non-secret env → ConfigMap. `SYSTEM_ID` is the install's system principal (see *The system principal is write-once* below): set it once at install, a UUID recommended, or leave it out for `SYSTEM`. Others, e.g. `AUTH0_DOMAIN`, `PUBLIC_API_BASE_URL`, `WEB_APP_URL`, `CORS_ORIGIN`. `WEB_APP_URL` (invite links) and `PUBLIC_API_BASE_URL` (where webhook toolpack runtimes call back) default from `ingress.host`. Without the chart's ingress, set them here. A missing `WEB_APP_URL` refuses invitations; a missing `PUBLIC_API_BASE_URL` only stops webhook tools that stream data in, or return results too large to send inline (`WEBHOOK_CALLBACK_UNCONFIGURED`), so an install without custom webhook toolpacks can leave it. The install notes and a startup warning name either one. `AI_MODEL_<ROLE>` (`AI_MODEL_AGENT`, `AI_MODEL_CHART_CODEGEN`, `AI_MODEL_SPREADSHEET_INTERPRET`, `AI_MODEL_API_FIELD_CLASSIFIER`, `AI_MODEL_API_TRANSFORM_SUGGESTER`, `AI_MODEL_VIEW_FILTER_SUGGESTER`) overrides one AI role's default model with another catalog id (`ai.roleDefaults` sets the same keys; a key in `config` wins); an empty value, or one not in the catalog or not listing the role, refuses boot with `AI_MODEL_CONFIG_INVALID`, and the boot log names the model each role resolved to. `AI_PROMPT_CACHING` (`on` by default, or `off`) controls whether the agent and chart codegen ask the provider to cache their prompt prefix; `off` keeps no prefix at the provider and costs more per turn, and any other value refuses boot. |
| `secrets` | `{}` | Secret env → Secret (e.g. `ENCRYPTION_KEY`, `ANTHROPIC_API_KEY`, `OAUTH_STATE_SECRET`). To rotate `ENCRYPTION_KEY` (#1181), put the old key in `ENCRYPTION_KEYS_PREVIOUS` as JSON `{"<version>": "<base64 key>"}` and raise `ENCRYPTION_KEY_VERSION` in `config` (default 1): stored secrets stay readable, new ones use the new key, and a malformed ring refuses boot. Never `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` on a residency install: the API refuses to boot with them. |
| `existingSecret` | `""` | Use a pre-created Secret instead of rendering one from `secrets`. |
| `connectors.active` | `[]` | The connector types the install offers (#1276): any of `sandbox`, `file-upload`, `google-sheets`, `microsoft-excel`, `rest-api`. Empty offers `sandbox`, `file-upload` and `rest-api` plus each OAuth type whose settings are set (#1362); with an `existingSecret`, empty offers all five. A listed OAuth type without its settings refuses the install. Others show as Inactive and their connections become read-only until offered again; nothing is deleted. An unknown type refuses the install. The upgrade hook applies a change before the rollout. Rendered as `CONNECTOR_TYPES`; a `config.CONNECTOR_TYPES` wins. See *Egress*. |
| `outbound.allowedPrivateHosts` | `[]` | Private hosts and ranges, with ports, that REST connections and webhook toolpacks may reach (#1275): `host[:port\|:*]`, `ipv4[/prefix][:port\|:*]` or `[ipv6[/prefix]][:port\|:*]`; no port means 80 and 443. A range must lie in private space (IPv6 /32 or narrower); a bad entry refuses to start, and cloud metadata addresses stay refused whatever the list says. Install-wide; set it here, not in `config`. See *Private hosts* under *Egress*. |
| `jobs.bulkWorkerConcurrency` | `null` (2) | `JOBS_BULK_WORKER_CONCURRENCY` (#1459): how many bulk jobs (bulk transform, geocode, bulk action) each API replica runs at once, on a worker of their own. Unset keeps the API's default, shown in brackets. See *Job limits* below. |
| `jobs.perOrgCap.bulk` / `.query` / `.pipeline` | `null` (1 / 3 / 1) | `JOBS_PER_ORG_CAP_BULK` / `_QUERY` / `_PIPELINE`: how many jobs of each kind one organization may run at once, across every replica. Bulk jobs, the agent's SQL queries, and syncs, imports and system jobs. |
| `jobs.orgDeferMs` | `null` (5000) | `JOB_ORG_DEFER_MS`: how often a job held back by its organization's cap is checked again, in milliseconds, at most 3600000 (an hour). |
| `email.provider` | `""` | Invitation email (#1184): `""`/`off` sends none (invitations are shared by copying their link), `smtp` sends through your relay, `ses` through Amazon SES with the pod's AWS credentials. |
| `email.from` | `""` | The From address, required with a provider. |
| `email.fromName` | `""` | The display name on the From line; empty means "Portals AI". |
| `email.signupAlertEmail` | `""` | Sign-up alert (#1230): one address told about each sign-up that creates a new organization (the owner's name and email, the organization, the time and the tier). Empty sends none, and it's ignored while email is off. Anything but one address refuses the API's boot. |
| `email.smtp.host` / `email.smtp.port` | `""` / `587` | The relay. Put `SMTP_PASSWORD` in `secrets` (or `existingSecret`) when it needs auth. |
| `email.smtp.security` | `starttls` | `starttls` (587) or `tls` (465). Plaintext isn't offered. |
| `email.smtp.user` | `""` | The relay's username; set it with `SMTP_PASSWORD`, or neither. |
| `email.smtp.tlsRejectUnauthorized` | `true` | Leave on. `false` accepts any certificate, for a local test relay only. |
| `email.ses.region` / `email.ses.configurationSet` | `""` | SES's region (default: the pod's) and the configuration set bounce events are published from. |
| `email.ses.eventsTopicArn` | `""` | The SNS topic SES publishes bounces and complaints to. Set, the API accepts `POST /api/webhooks/ses` from that topic only; unset, the route 404s. |
| `ai.connections` | `[]` | `AI_CONNECTIONS` (#1176): where each AI provider is reached and how it authenticates, one object per connection with an `id` and a `type` (`anthropic`, `bedrock`, `azure`, `vertex`, `openai`, `openai-compatible`). A connection never holds a secret: it names the env var that does (`apiKeyEnv`, set in `secrets`), or uses the pod's cloud identity. See [AI providers](#ai-providers). |
| `ai.catalog` | `[]` | `AI_MODEL_CATALOG`: the models the install offers, each one pinned model on one connection with its roles and capabilities. Empty keeps the built-in Anthropic catalog; set, it replaces it. |
| `ai.roleDefaults` | `{}` | Role → catalog id, rendered as `AI_MODEL_<ROLE>`. With your own catalog, name all six roles unless the catalog keeps the built-in ids. |
| `ai.promptCaching` | `""` | `AI_PROMPT_CACHING`: `""` or `on` caches the agent's and chart codegen's prompt prefix at the provider; `off` doesn't. |
| `ai.byoPolicy.enabled` / `.connectionTypes` | `false` / `[]` | `AI_BYO_POLICY`: which connection types an organization may bring its own provider account for. Off by default; enabled needs at least one type, and each type needs a catalog entry on a connection of that type (`byoOnly: true` offers it only on organizations' own accounts): the API refuses to start on a type no model runs on, and warns when every model left for a type is deprecated. |
| `api.replicaCount` / `web.replicaCount` | `1` | Replicas. |
| `web.basemap.mode` | `none` | Map basemap for every map, whatever its own spec names: `none` (data on a plain background, no tile traffic), `custom` (your tile server) or `default` (CARTO + OpenStreetMap, third-party egress). See *Egress*. |
| `web.basemap.styleUrl` / `.styleUrlDark` | `""` | With `custom`: a MapLibre style JSON URL or a raster XYZ template (`https://…/{z}/{x}/{y}.png`); `styleUrl` is required, `styleUrlDark` optional (used in the dark theme). Must be `http(s)`. A template supports `{z}`, `{x}` and `{y}` only; a Leaflet-style `{s}` subdomain isn't expanded, so name one host. |
| `web.basemap.attribution` | `""` | Attribution shown for an XYZ template; a style JSON carries its own. |
| `web.basemap.hosts` | `[]` | With `custom`: every origin the style loads from (`https://…`, no path, no `*` wildcard: list each host), when its glyphs, sprites or tiles live on hosts other than `styleUrl`'s. The app's Content-Security-Policy allows exactly these; empty allows the origins of `styleUrl` and `styleUrlDark`. See *Egress*. |
| `web.csp.mode` | `enforce` | The web app's Content-Security-Policy: `enforce` (browsers refuse any load from a host the policy doesn't name) or `report-only` (browsers only report violations, to check a new install). See *Egress*. |
| `web.aiPlatformAccountName` | `""` | What the app calls this install's AI account. Each AI result names the model that produced it and the account it ran on, and Settings → Organization → AI models shows the same name. Empty shows "your organization's install". At most 120 characters. An organization's own provider account can't be given this name (or "Portals AI"), so answers it pays for stay distinguishable. |
| `api.resources` / `web.resources` | see values | Resource requests/limits. |
| `postgresql.enabled` | `true` | Bundle PostgreSQL (PostGIS image). `false` → use `postgresql.external`. |
| `postgresql.image.*` | `imresamu/postgis:17-3.5` | Bundled DB image (PostGIS, arm64 + amd64). |
| `postgresql.auth.username` / `.password` / `.database` | `portalai` | The bundled DB's app user, which owns the database. |
| `postgresql.auth.postgresPassword` | `""` | The bundled DB's `postgres` superuser, used only by the migrate/upgrade jobs. Generated on first install and kept in the `<release>-portalai-postgresql` Secret unless set. |
| `postgresql.persistence.size` / `redis.persistence.size` / `objectStorage.persistence.size` / `bundledIssuer.persistence.size` | `8Gi` / `8Gi` / `20Gi` / `1Gi` | Each bundled dep's volume; `.storageClass` picks its class. |
| `postgresql.external.*` | `""` | Managed DB host/port/database/user/password. |
| `postgresql.external.migrationUser` / `.migrationPassword` / `.migrationExistingSecret.{name,key}` | `""` / `""` / `""`,`password` | Optional privileged user for an external DB whose app user lacks CREATEROLE; used only to create the SQL reader role and grant it to the app user (#660). Only the migrate/upgrade jobs receive it. See *Restricted SQL reader role* below. |
| `redis.enabled` | `true` | Bundle Redis 7.4 (append-only file on its volume: the durable BullMQ store). `false` → `redis.external.url`. |
| `redis.external.url` | `""` | Managed Redis URL. `rediss://` connects over TLS (#852). |
| `redis.external.tls.caSecret.{name,key}` | `""`,`ca.crt` | Secret holding a private CA's PEM for a `rediss://` URL; reaches the API as `REDIS_TLS_CA`. Leave empty when the cert chains to a public root. |
| `objectStorage.enabled` | `true` | Bundle SeaweedFS as the S3 store. `false` → `objectStorage.external.*`. |
| `objectStorage.publicHost` | `""` | The object store's public hostname (no port), served by the chart's ingress. **Uploads need it**: browsers PUT to presigned URLs, which carry this host. |
| `objectStorage.bucket` | `portalai-uploads` | Bundled bucket, created by a post-install/post-upgrade Job. It isn't versioned, so the API's deletes (on import, and the hourly sweep of uploads left uncommitted for 24 h) remove an upload at once; it has no expiry rule of its own, so an upload whose delete failed stays until removed by hand. |
| `objectStorage.auth.accessKey` / `.secretKey` | `portalai` / `""` | The app's S3 credentials, scoped to the bucket. The secret key is generated on first install and kept in the `<release>-portalai-s3` Secret unless set. |
| `objectStorage.external.*` | see values | External S3 endpoint/region/bucket/path style. Credentials come from `secrets` (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`) or the pod's cloud identity. Uploads are transient (deleted on import; uploads left uncommitted for 24 h are deleted by an hourly sweep), so give the bucket an expiry rule: current objects after 7 days and, if it is versioned, noncurrent versions after 1 day, or a deleted upload's bytes stay. |
| `networkPolicy.egress.enabled` | `false` | Opt-in egress `NetworkPolicy` for the api, migrate, seed and upgrade pods (#1163). See [Egress](#egress). Decide it per install in the security review's checklist. |
| `networkPolicy.egress.dnsNamespace` | `kube-system` | Namespace of the cluster DNS the policy allows (UDP/TCP 53). |
| `networkPolicy.egress.dnsIpBlocks` | `[169.254.20.10/32]` | Node-local DNS addresses the policy also allows on 53 (NodeLocal DNSCache's default, which no selector matches). Set `[]` where the cluster has none. |
| `networkPolicy.egress.extraEgress` | `[]` | Extra `NetworkPolicy` egress rules, verbatim: an AI proxy (`ANTHROPIC_BASE_URL`), an OIDC issuer or an object store on a port the policy doesn't derive. Give each its `ports`; a rule with none allows every port. |
| `migrate.enabled` | `true` | Run first-install migrations: a `pre-install` hook with an external DB; with the bundled DB, a Job that waits for it (the API and seed wait for its migrations). A first install with the bundled DB refuses `false`, since nothing else can migrate it. |
| `seed.enabled` | `true` | Run first-install global seeds as a `post-install` hook Job. |
| `upgrade.enabled` | `true` | On `helm upgrade`, run migrations + seeds as one advisory-locked `pre-upgrade` hook Job (`db:upgrade`). |
| `ingress.enabled` | `false` | Route `/api` → API, `/` → web on `ingress.host`. |
| `ingress.className` | `""` | IngressClass. |
| `ingress.tls.enabled` / `.secretName` | `false` / `""` | TLS via a (cert-manager-issued) secret. |
| `bundledIssuer.enabled` | `false` | Deploy Keycloak as the OIDC issuer, with a `portalai` realm and SPA client imported at start; `oidc.*` default from it (an explicit `oidc.*` value wins). Needs `ingress.enabled` + `ingress.host`. |
| `bundledIssuer.host` | `""` | The issuer's public hostname (no port), served by the chart's ingress. Browsers and the API pods must both resolve it. |
| `bundledIssuer.realm` / `.clientId` / `.audience` | `portalai` / `portalai-web` / `portalai-api` | Realm, SPA client and the access token `aud` the API validates. |
| `bundledIssuer.admin.username` / `.password` | `admin` / `""` | Keycloak's bootstrap admin. The password is generated on first install and kept in the `<release>-portalai-keycloak` Secret unless set. |

## AI providers

Every AI feature runs on a **model role** (`agent`, `chart_codegen`,
`spreadsheet_interpret`, `api_field_classifier`, `api_transform_suggester`,
`view_filter_suggester`). Leave `ai.*` empty and every role runs on the
built-in Anthropic catalog with `ANTHROPIC_API_KEY`, as before #1176. To run
them on models you choose, declare **connections** and a **catalog**, and name
each role's default:

```yaml
ai:
  connections:
    # An OpenAI-compatible server in the cluster (vLLM, Ollama). apiKeyEnv is
    # optional; give it when the server checks a key.
    - id: vllm
      type: openai-compatible
      baseURL: http://vllm.ai.svc.cluster.local:8000/v1
    # Bedrock with the pod's identity: no keys in the chart.
    - id: bedrock
      type: bedrock
      region: us-east-1
  catalog:
    - id: gpt-oss-120b
      connection: vllm
      model: openai/gpt-oss-120b          # the name vLLM serves it under
      displayName: gpt-oss 120B
      roles: [agent, chart_codegen]
      capabilities: { tools: true, streaming: true, structuredOutput: native, contextTokens: 131072, reasoning: true }
    - id: claude-haiku-4-5-bedrock
      connection: bedrock
      model: us.anthropic.claude-haiku-4-5-20251001-v1:0
      displayName: Claude Haiku 4.5 (Bedrock)
      roles: [spreadsheet_interpret, api_field_classifier, api_transform_suggester, view_filter_suggester]
      capabilities: { tools: true, streaming: true, structuredOutput: native, contextTokens: 200000, reasoning: false }
  roleDefaults:
    agent: gpt-oss-120b
    chart_codegen: gpt-oss-120b
    spreadsheet_interpret: claude-haiku-4-5-bedrock
    api_field_classifier: claude-haiku-4-5-bedrock
    api_transform_suggester: claude-haiku-4-5-bedrock
    view_filter_suggester: claude-haiku-4-5-bedrock
```

**In-cluster only.** To keep every model call inside the cluster, put all six
roles on a server you run and declare no other connection. Leave
`ai.byoPolicy` off (its default), or allow only `openai-compatible`: an
organization's own account on any other type reaches that provider's cloud:

<!-- in-cluster-only example: apps/api/src/__tests__/helm-readme-ai-example.test.ts boots it -->
```yaml
ai:
  connections:
    - id: vllm
      type: openai-compatible
      baseURL: http://vllm.ai.svc.cluster.local:8000/v1
  catalog:
    - id: gpt-oss-120b
      connection: vllm
      model: openai/gpt-oss-120b
      displayName: gpt-oss 120B
      roles: [agent, chart_codegen, spreadsheet_interpret, api_field_classifier, api_transform_suggester, view_filter_suggester]
      capabilities: { tools: true, streaming: true, structuredOutput: json, contextTokens: 131072, reasoning: true }
  roleDefaults:
    agent: gpt-oss-120b
    chart_codegen: gpt-oss-120b
    spreadsheet_interpret: gpt-oss-120b
    api_field_classifier: gpt-oss-120b
    api_transform_suggester: gpt-oss-120b
    view_filter_suggester: gpt-oss-120b
```

With the egress policy on, port 8000 needs an `extraEgress` rule to the
server's pods. Also turn off the other vectors you don't want (web search,
geocoding, basemaps); the security review lists them. The startup log always
lists the built-in `anthropic` connection alongside yours; with no catalog
entry on it, nothing calls it.

### Ollama

An [Ollama](https://ollama.com) server is an `openai-compatible` connection.
Run it wherever suits you: as a Service in the cluster, as below, or on any
host the cluster can reach (Docker Desktop's cluster reaches a server on its
own host at `http://host.docker.internal:11434/v1`). The server needs:

- a context of at least the entry's `contextTokens`: start it with
  `OLLAMA_CONTEXT_LENGTH=65536`, since its default of 4,096 silently cuts an
  agent turn's prompt;
- to listen where the pods can reach it. For a server outside the cluster,
  bind it to the address the cluster reaches it on rather than every
  interface: Ollama has no authentication, so anyone who can reach its port
  can run, pull and delete models. If it must listen on all interfaces
  (`OLLAMA_HOST=0.0.0.0:11434`), firewall the port to the cluster;
- the model pulled (`ollama pull gpt-oss:20b`). Name an exact tag: the API
  refuses `:latest`.

Declare `structuredOutput: native`: Ollama enforces the response schema the
API sends, so every structured result comes back in the shape it expects. With
`json` the schema isn't sent and the model has to guess the shape from the
prompt, which a small model sometimes gets wrong.

With the egress policy on, port 11434 needs an `extraEgress` rule to the
server, e.g. `{to: [{namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: ollama}}}], ports: [{protocol: TCP, port: 11434}]}`.

<!-- Ollama example: apps/api/src/__tests__/helm-readme-ai-example.test.ts boots it -->
```yaml
ai:
  connections:
    - id: ollama
      type: openai-compatible
      baseURL: http://ollama.ollama.svc.cluster.local:11434/v1
  catalog:
    - id: gpt-oss-20b
      connection: ollama
      model: gpt-oss:20b
      displayName: gpt-oss 20B
      roles: [agent, chart_codegen, spreadsheet_interpret, api_field_classifier, api_transform_suggester, view_filter_suggester]
      capabilities: { tools: true, streaming: true, structuredOutput: native, contextTokens: 65536, reasoning: true }
  roleDefaults:
    agent: gpt-oss-20b
    chart_codegen: gpt-oss-20b
    spreadsheet_interpret: gpt-oss-20b
    api_field_classifier: gpt-oss-20b
    api_transform_suggester: gpt-oss-20b
    view_filter_suggester: gpt-oss-20b
```

Set `web.aiPlatformAccountName` to what your organization calls this
install's AI, since each AI result names the model and the account it ran on.

The chart renders these as JSON env (`AI_CONNECTIONS`, `AI_MODEL_CATALOG`,
`AI_MODEL_<ROLE>`); the API validates them at boot and refuses to start with
`AI_MODEL_CONFIG_INVALID` and a list of every problem. The boot log names each
role's model and each connection's type, and warns about any setting a model's
provider can't take (for example, prompt-cache markers on an
OpenAI-compatible server).

- **Connection settings.** `anthropic`: `apiKeyEnv` (default
  `ANTHROPIC_API_KEY`), optional `baseURL`. `bedrock`: `region`, and
  `accessKeyIdEnv` / `secretAccessKeyEnv` (optional `sessionTokenEnv`) only
  if the pod has no AWS identity. `azure`: `apiKeyEnv` and `resourceName` or
  `baseURL` (not both), optional `apiVersion`; the catalog `model` is your
  deployment name. `vertex`: `project`, `location`, and `credentialsJsonEnv`
  naming a variable that holds a service-account key's JSON (not a file
  path), or nothing for the pod's Application Default Credentials (workload
  identity on GKE). `openai`: `apiKeyEnv`, optional `baseURL` and
  `organization`. `openai-compatible`: `baseURL`, optional `apiKeyEnv`. Put
  each named key in `secrets` (or `existingSecret`); a named variable that's
  unset refuses boot, and so does one holding the platform's own secrets
  (`DATABASE_URL`, `REDIS_URL`, `ENCRYPTION_KEY`, `AUTH0_*`, `STRIPE_*`…),
  which would otherwise go to the provider as its key. An `anthropic` or
  `openai` connection without `baseURL` goes to that vendor's API:
  `ANTHROPIC_BASE_URL` applies only to the built-in connection, and
  `OPENAI_BASE_URL` to none.
- **Bedrock identity.** On EKS, give the API's service account an IAM role
  (IRSA) allowed `bedrock:InvokeModel` and
  `bedrock:InvokeModelWithResponseStream` on the inference profiles you list.
  The API uses the default AWS credential chain, so an instance role or
  `AWS_*` env also works.
- **Capabilities are yours to vouch for.** A role refuses a model below its
  floor: the agent needs `tools`, `streaming` and at least 65,536 context
  tokens; chart codegen at least 16,384; the other four need
  `structuredOutput` (`native` for a JSON-schema API, `json` for an
  `openai-compatible` server that only does JSON mode). The API can't check
  that a server actually does what you declare, so declare what you've tested.
- **Start a self-hosted server with the context you declare.** An
  `openai-compatible` server keeps its own context limit and silently cuts a
  longer prompt, so a model can answer without ever seeing the question. An
  agent turn's prompt is over 30,000 tokens before any conversation. Start
  the server with at least the entry's `contextTokens`: `--max-model-len` on
  vLLM, `OLLAMA_CONTEXT_LENGTH` on Ollama (whose default is 4,096).
- **Pinning is yours.** An id names one model for good, since tiers and
  organizations' choices refer to it: a new version is a new entry, and an old
  one retires with `deprecated: { retiresOn: YYYY-MM-DD }`. The API refuses a
  recognisable moving alias (`…-latest`, an undated OpenAI family name, a
  Bedrock Claude id without its regional profile prefix such as `us.`), but it
  can't tell what an in-cluster server's model name points at: keep that name
  fixed to one set of weights.
- **Your endpoints bypass the URL guard.** Organization-entered URLs
  (toolpacks, REST sources) go through a guard that refuses private addresses
  and ports other than 80 and 443, except what `outbound.allowedPrivateHosts`
  names (#1275). A connection's `baseURL` is yours, not an
  organization's, so the API calls it directly, in-cluster address and port
  included. Only an operator can set one.
- **Organizations use each role's default.** On the hosted service, a plan
  can let an organization choose other catalog models for a role. Plans on
  an install are managed by our operator tooling, which an install doesn't
  run, so every organization on an install uses each role's default model.
  Choose those defaults with `AI_MODEL_<ROLE>`. The exception is
  `ai.byoPolicy`: with it on, an organization whose plan allows its own
  provider accounts can move a role onto its own account, running a catalog
  model offered on that account's connection type.

## Notes & caveats

- **Bundled deps are evaluation-grade** (single replica, no HA, no backups,
  in-cluster). Production points at managed services through the
  `enabled: false` toggles: managed PostGIS, Redis and S3.
- **Job limits (#1459).** Each `jobs.*` value must be a whole number from 1
  to 2147483647, and `jobs.orgDeferMs` at most 3600000 (an hour: a held-back
  job keeps its data read-only while it waits): `helm install` refuses anything else, as the API refuses to start
  with it, and a key set in `config` wins. The per-organization caps are
  checked in the database, so they count across every API replica: raising
  `api.replicaCount` doesn't let one organization run more at once. The bulk
  worker's concurrency is per replica, so the bulk jobs running at once, and
  their memory, grow with it times the replica count; size `api.resources` to
  match. A job held back by its organization's cap shows as "waiting to
  start" and keeps the data it will change read-only until it runs.
- **Upgrades run one job, with one signal (#581).** On `helm upgrade` the
  `upgrade` hook (`pre-upgrade`) runs `db:upgrade` — pending migrations + the
  idempotent global seed, under a session advisory lock so two concurrent passes
  never both migrate. It prints `UPGRADE COMPLETE` and exits non-zero on failure;
  read it with `kubectl logs job/<release>-upgrade`. The job is kept until the
  next upgrade replaces it, a failed one included, so its log stays readable.
  Prefer `helm upgrade --atomic`: a failed upgrade then rolls the *workloads*
  back automatically, while the expand-only schema stays valid under the
  previous image (on a local cluster, an upgrade to an image that couldn't be
  pulled failed its hook and rolled back while the app kept serving). Migrations are
  forward-only — a mistake is undone by a new forward migration, never a
  down-migration. Set `upgrade.enabled=false` to fall back to migrate-only.
- **Some upgrades must go through an earlier release first.** A column is
  dropped one release after the code stops reading it, so the previous image
  still works on the old schema during a rollout. Skipping that release breaks
  the guarantee: the hook drops the column while old pods still select it, so
  their reads fail until the rollout ends, and an `--atomic` rollback puts the
  old image on a schema without the column. Upgrade through each release
  listed here, in order:
  - **The release that removed the default station (#1114)**, before any
    release that drops `organizations.default_station_id` (#1118).
  - **v1.7.0, which bundled connector icons into the app (#1277)**, before
    any release that drops `connector_definitions.icon_url` (#1283).
- **Hook jobs read their own copy of the env.** A `pre-install` or
  `pre-upgrade` hook runs before Helm creates or updates the release's
  ConfigMap and Secret, so the migrate and upgrade jobs load
  `<release>-portalai-hook-config` and `-hook-secret`, rendered from the same
  values just before them. A value added or changed by an upgrade reaches that
  upgrade's migrations. With `existingSecret`, the jobs read your Secret
  directly, so update it before the upgrade. Helm deletes the copies once the
  hooks succeed; a failed run keeps them until the next one.
- **What `helm uninstall` leaves.** Hook objects aren't part of the release:
  the last migrate, seed and upgrade Jobs (kept for their logs) and, after a
  failed upgrade, the hook copies of the env. The bundled deps' volumes stay
  too, as with any StatefulSet. To remove everything:
  `kubectl -n <ns> delete job,configmap,secret,pvc -l app.kubernetes.io/instance=<release>`.
- **Bundled passwords are set on first start.** Postgres applies
  `postgresql.auth.password` / `.postgresPassword` only when it initializes an
  empty volume, and Keycloak applies `bundledIssuer.admin.password` only when it
  bootstraps. Changing one after install updates the chart's Secrets but not
  the service, and the app or jobs then fail to authenticate. To rotate, change
  the password in the service first (`ALTER ROLE`, Keycloak's admin console),
  then set the value.
- **The system principal is write-once (#953).** `config.SYSTEM_ID` is the
  id every platform-created row carries as `createdBy` (seeds, provisioned
  defaults, migration backfills), and the id members' "read what the platform
  provisioned" grants match. Set it at install, a UUID is recommended so the
  install's system rows are traceable to it (prod does the same), or leave it
  out for `SYSTEM`. After that it never changes: an upgrade that sets a
  different value fails (`config.SYSTEM_ID is write-once…`) before anything is
  applied, because a new id would strand every row written under the old one.
  An upgrade that leaves it out keeps the installed value, read back from the
  release's ConfigMap. The check reads the release's objects, not the
  database, so it guards upgrades of a live release only:
  - under `helm template` / GitOps (no `lookup`) it doesn't run. Set the value
    explicitly on every render; leaving it out renders `SYSTEM`, and a changed
    value applies unchecked;
  - a reinstall over a database that outlived the release (an external DB, a
    kept PVC, a changed `fullnameOverride`) isn't checked either. Reuse the
    original value. The API and the migrate hook refuse a mismatch with the
    principal the database recorded (#956), so a wrong value fails the hook
    instead of stranding rows; but a release-level refusal is earlier.
- **Generated passwords need `lookup`.** An empty password is generated once
  and kept by reading the existing Secret back, which works under
  `helm install`/`upgrade` against a cluster. `helm template`, `--dry-run` and
  GitOps renderers (Argo CD, Flux in template mode) can't read the cluster, so
  they draw a new value on every render. There, set
  `postgresql.auth.postgresPassword`, `objectStorage.auth.secretKey` and
  `bundledIssuer.admin.password` explicitly (e.g. from a sealed or external
  secret).
- **First install with the bundled DB.** The bundled DB is part of the
  release, so it doesn't exist during `pre-install`. The migration therefore
  runs as a plain Job that waits for the DB, and the API pods and the seed
  hook wait for its migrations before they start. `helm install --wait` works
  as usual. With an external DB the migration is a `pre-install` hook.
- **Bundled issuer over http.** Without ingress TLS the `portalai` realm
  accepts plain http (`sslRequired: none`); with TLS it requires https for
  non-private clients. Keycloak's own `master` realm, which serves the admin
  console, always requires https for non-private clients, so on an http
  install reach the console from a private network or with
  `kubectl port-forward`. The realm is imported once, so a later TLS change
  doesn't alter it.
- **Bundled issuer users.** The realm has no self-registration: create each
  user in Keycloak's admin console (`https://<bundledIssuer.host>/admin/`, the
  install notes print how to read the admin password) and mark the email
  verified. Realm changes made there survive restarts and upgrades: the import
  skips a realm that already exists.
- **TLS.** With `ingress.tls.enabled=true`, provide `ingress.tls.secretName`.
  For cert-manager, add the issuer annotation via `ingress.annotations`
  (e.g. `cert-manager.io/cluster-issuer: letsencrypt`).
- **No Bitnami.** The chart used Bitnami subcharts until #946. Their pinned
  images are gone from `docker.io/bitnami`, and MinIO no longer publishes
  images, so the bundled deps moved to the chart's own templates. The
  `minio.*` values are now `objectStorage.*`; the schema refuses `minio`.
- **Restricted SQL reader role (#660).** Agent SQL runs under a NOLOGIN
  Postgres role (`PORTAL_SQL_READER_ROLE`, default `portalai_sql_reader`, set
  it through `config`) that can read only each session's own views. Migration
  `0118` creates it, which needs a user with CREATEROLE. The migrate/upgrade
  jobs use a privileged `MIGRATE_DATABASE_URL` (jobs only) **just to create
  the role and grant it to the app user**; the schema migrations still run as
  the app user, so it keeps owning every table:
  - **Bundled DB:** its `postgres` superuser is used automatically.
  - **External DB:** set `postgresql.external.migrationUser` to a superuser
    or CREATEROLE user, with `migrationPassword` or
    `migrationExistingSecret`. The password reaches the job as its own
    variable (`MIGRATE_DATABASE_PASSWORD`), never inside the URL, so it needs
    no URL-encoding.
  - **Or provision it by hand** once, as a privileged user, then migrate as
    the app user as usual:
    ```sql
    CREATE ROLE portalai_sql_reader NOLOGIN;
    GRANT portalai_sql_reader TO <app user> WITH SET TRUE;  -- PG16+; plain GRANT before 16
    GRANT USAGE ON SCHEMA public TO portalai_sql_reader;
    ```

  Without a usable role the API still boots, but every SQL tool (and map
  tiles over session views) refuses with `PORTAL_SQL_UNAVAILABLE` (503); it
  never runs agent SQL with the app user's privileges. The API logs
  `portal-sql.reader-role-ok` or `portal-sql.reader-role-unavailable` (with
  the reason) at boot, and re-checks on the next SQL call, so no restart is
  needed once the role exists. The role must hold no grants of its own: the
  check refuses a role that can read any application table.
- **After restoring a database onto another cluster, provision the role
  again.** Roles belong to the cluster, not the database, so a `pg_dump`
  restore doesn't bring the reader role, and `db:upgrade` won't recreate it:
  migration `0118` is already recorded as applied. The API then refuses SQL
  tools (`reader-role-unavailable … does not exist`) until the role exists.
  Re-apply `0118` as a CREATEROLE user, or run the manual statements above.
- **No AWS runtime dependency.** `DB_MASTER_SECRET_ARN` is never set; the DB
  password is carried in the `DATABASE_URL` Secret. (AWS Marketplace
  entitlement, if enabled, is the exception: the Entitlement Service is
  us-east-1 only. Setup:
  [`docs/AWS_MARKETPLACE.runbook.md`](../../../docs/AWS_MARKETPLACE.runbook.md).)

## Egress

What the install sends outside the cluster is decided per vector in the
deployment security review (`docs/DEPLOYMENT_SECURITY_REVIEW.md` §1), which
lists every server-side and browser-side call with its switch. The ones a
residency operator most often needs to know about:

- **LLM.** With `ai.catalog` empty, every model call goes to Anthropic
  directly, or to `ANTHROPIC_BASE_URL` when it is set (a proxy or gateway).
  With a catalog, each role's calls go to the connection its model is on (see
  [AI providers](#ai-providers)), and only there:

  | Connection type | Host the API calls |
  |---|---|
  | `anthropic` | `api.anthropic.com`, or its `baseURL` |
  | `bedrock` | `bedrock-runtime.<region>.amazonaws.com`, plus STS when the pod's identity is IRSA |
  | `azure` | `<resourceName>.openai.azure.com`, or its `baseURL` |
  | `vertex` | `<location>-aiplatform.googleapis.com` (`aiplatform.googleapis.com` for `global`), plus `oauth2.googleapis.com` for a key's token |
  | `openai` | `api.openai.com`, or its `baseURL` |
  | `openai-compatible` | its `baseURL`, usually a Service in the cluster |

  All are HTTPS on 443 except a `baseURL` you give another port: an in-cluster
  vLLM on 8000 or Ollama on 11434 needs an `extraEgress` rule when the egress
  policy is on. Some roles send record or sample values; the review lists
  which. With `ai.byoPolicy` on, an organization's own account sends the
  roles it moves on its own key, through your connection of that type: its
  `baseURL` if you set one, or the vendor's API. Azure goes to the
  organization's own resource (`<resourceName>.openai.azure.com`), and
  Bedrock and Vertex to the organization's own region or project. An
  organization never enters a URL. The agent and chart codegen ask the
  provider to cache their prompt prefix (up to an hour);
  `ai.promptCaching: "off"` turns that off.
- **Map basemaps (browser).** The chart defaults `web.basemap.mode` to
  `none`: maps draw their data on a plain background and browsers fetch no
  tiles. Set `custom` with a `styleUrl` to use a tile server you run (its style
  and tiles must allow CORS from the app's origin), or `default` to use CARTO
  and OpenStreetMap, which then receive each viewer's IP and map viewport. The
  setting applies to every map, including a map whose spec names its own
  basemap URL (under `default`, a spec may pick another style only on the
  CARTO and OpenStreetMap hosts). If a `custom` basemap fails (its style errors or hasn't loaded
  within 10 seconds, or its tiles fail before any loads), maps still render
  their data and show "Basemap unavailable".
- **What browsers may load (Content-Security-Policy, #1285).** The web image
  sends a policy on every page, built at startup from this install's config,
  and browsers refuse any script, image, font, frame or connection to a host
  it doesn't name. It allows the app's own origin (which serves `/api`), the
  OIDC issuer (connections, and the frame it may renew sessions in), the
  upload store browsers PUT files to (`objectStorage.publicHost`, or
  `objectStorage.external.endpoint`, or the AWS S3 bucket host), the basemap
  for `web.basemap.mode` (CARTO and OpenStreetMap for `default`, the origins
  of `styleUrl`/`styleUrlDark` or `web.basemap.hosts` for `custom`, none for
  `none`), and Google's Picker only when `config.GOOGLE_OAUTH_CLIENT_ID` is
  set. Nothing else, no wildcards. Browsers send each violation to the
  install's own API (`POST /api/public/csp-report`, one log line per
  violation); no report leaves the install. Set `web.csp.mode: report-only`
  to see what a new install's pages would load without blocking it. The
  chart sandbox (`/assets/chart-sandbox-*.html`) carries its own, stricter
  policy: no network at all.
- **Network egress (opt-in).** `networkPolicy.egress.enabled=true` limits the app's pods (api, migrate, seed, upgrade) to:
  - TCP 443/80 anywhere, IPv4 and IPv6, including in-cluster pods (an ingress controller in front of the bundled issuer): the AI provider, the identity provider, and toolpack and REST URLs, which the API also holds to ports 80 and 443 unless `outbound.allowedPrivateHosts` names another;
  - each `outbound.allowedPrivateHosts` range entry on another port: its range on that port, or every port for `*` (#1275). A hostname entry on another port renders no rule; add it to `extraEgress`;
  - DNS in `dnsNamespace` and at `dnsIpBlocks` (NodeLocal DNSCache);
  - Postgres, Redis, object storage and the bundled issuer: the bundled pods by selector, or the external services' ports read from `postgresql.external.port`, `redis.external.url` and `objectStorage.external.endpoint`.

  Anything else on another port goes in `extraEgress`, or that dependency is cut off: an `ANTHROPIC_BASE_URL` proxy on 8080, an in-cluster model server on 8000, an OIDC issuer on 8443, MinIO behind an endpoint with no explicit port. Give each entry its `ports`: Kubernetes reads a rule with none as every port to its destinations, so an entry like `{to: [{ipBlock: {cidr: 0.0.0.0/0}}]}` undoes the restriction. It needs a CNI that enforces `NetworkPolicy` (Calico, Cilium, and others). Off by default.

  The policy is an ordinary release resource, so the `pre-install` migrate Job (external DB) and the `pre-upgrade` upgrade Job run before Helm applies it: under the previous release's policy, or none on a first install. To change an external service's port, upgrade twice: first add the new port to `extraEgress`, then change the port.
- **Private hosts (#1275).** The API refuses a REST connection or webhook toolpack whose host resolves to a non-public address, or that uses a port other than 80 and 443, on every request and every redirect. `outbound.allowedPrivateHosts` opens named private destinations and nothing else:
  - `erp.corp.internal:8443` lets that hostname (matched exactly) resolve to a private address, on port 8443 only;
  - `10.20.0.0/16` lets any host resolving inside the range through on 80 and 443; `10.20.0.0/16:*` on any port;
  - `"[fd12:3456::/48]:9000"`: IPv6 goes in brackets.

  A range must lie inside `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` or `fc00::/7` (IPv6 at /32 or narrower); anything else, or an entry that doesn't parse, refuses to start (`OUTBOUND_ALLOWLIST_CONFIG_INVALID`, naming it). Link-local addresses and the cloud metadata services (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`, `100.100.100.200`) are refused whatever the list says. A hostname entry trusts your DNS for that name. A refused request tells the user that whoever runs the install can allow the host; no organization can see or change the list. It is install-wide, so on an install several organizations share, each of them can reach what it names. Shrinking the list takes effect at the next request: a connection to a host no longer listed fails its next sync, and nothing is deleted.

  An internal host whose certificate comes from your own CA needs Node to trust that CA: `NODE_EXTRA_CA_CERTS` pointing at the CA's PEM in the API's pods. The chart has no general way to mount one yet (#1365); until then, build it into the image or mount it with a post-render patch. Toolpack URLs must be https in production; REST connections may use http.
- **Running the web image without this chart.** The image's own default is
  `BASEMAP_MODE=default` (CARTO + OpenStreetMap), the SaaS behaviour. Set
  `BASEMAP_MODE` (and `BASEMAP_STYLE_URL` for `custom`, `BASEMAP_HOSTS` for
  its other origins) in its environment. An unknown mode, `custom` without a
  style URL, or an origin that isn't a URL stops the container at startup
  with the key it couldn't use, rather than serving the app without its
  Content-Security-Policy. `CSP_MODE=report-only` makes the policy report
  only; the policy reads `AUTH_PROVIDER`/`OIDC_ISSUER`, `UPLOAD_S3_*` and
  `GOOGLE_OAUTH_CLIENT_ID` from the same environment.
- **Optional tools and connectors.** Web search and geocoding are off unless
  their keys are set.
- **Offering fewer connector types (#1276).** `connectors.active` lists the
  connector types the install offers (`sandbox`, `file-upload`,
  `google-sheets`, `microsoft-excel`, `rest-api`); empty offers all of them.
  A type left out shows as Inactive in the catalog and nothing connects or
  syncs through it, so leaving out `google-sheets` or `microsoft-excel` stops
  all traffic to Google or Microsoft, and `rest-api` stops calls to
  customer-named hosts. Its existing connections stay readable and resume when
  the type is offered again. Empty (the default) offers `sandbox`,
  `file-upload` and `rest-api`, plus `google-sheets` or `microsoft-excel` when
  their settings are set (#1362), so an install that adds its keys gets the
  type without listing it. `google-sheets` needs `GOOGLE_OAUTH_CLIENT_ID`,
  `GOOGLE_OAUTH_REDIRECT_URI`, `GOOGLE_PICKER_API_KEY` and a quoted
  `GOOGLE_CLOUD_PROJECT_NUMBER` in `config`, and `GOOGLE_OAUTH_CLIENT_SECRET`
  and `OAUTH_STATE_SECRET` in `secrets`; `microsoft-excel` needs
  `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_REDIRECT_URI` in `config`,
  and `MICROSOFT_OAUTH_CLIENT_SECRET` and `OAUTH_STATE_SECRET` in `secrets`.
  The chart refuses a listed type missing one, an OAuth secret put in
  `config` (a ConfigMap) and an unquoted project number, naming each. With an
  `existingSecret` the chart can't see the secrets: empty offers all five, and
  the API refuses to start (`CONNECTOR_TYPES_CONFIG_INVALID`) if one lacks its
  keys, so list the types such an install offers. A change applies
  through `helm upgrade`, whose upgrade hook writes it to the catalog; an API
  pod whose setting doesn't match the catalog refuses to start
  (`CONNECTOR_TYPES_OUT_OF_SYNC`), so edit the value only through an upgrade.
- **Invitation email (#1184).** Off unless `email.provider` is set. With
  `smtp`, the API connects to your relay (STARTTLS or TLS, never plaintext)
  and checks it can at boot, failing the start if it can't after three
  retries. With the egress policy on, a relay on 587 or 465 needs an
  `extraEgress` rule, e.g.
  `{to: [{ipBlock: {cidr: 203.0.113.25/32}}], ports: [{protocol: TCP, port: 587}]}`.
  With `ses`, it calls the SES API over 443. An email carries the invitee's
  address, the organization's and inviter's names, and the one-time invite
  link. With `email.signupAlertEmail` set, each sign-up that creates a new
  organization also sends that address the new owner's name and email, the
  organization's name and id, the time and the tier, through the same
  provider.
- **How the web image serves the app (#1131).** Hashed `assets/` are
  `Cache-Control: public, max-age=31536000, immutable`, and a missing one is a
  404; `index.html` and app routes are `no-cache`; `config.js` is `no-store`.
  JS, CSS, HTML, SVG and JSON are pre-compressed at build time and served with
  `Content-Encoding: gzip` (`gzip_static`) to clients that accept it. The image
  has no brotli module. An ingress or CDN in front can add brotli, and should
  keep `Vary: Accept-Encoding` and the cache headers. The `.gz` copies add
  about 1.5 MB to the image.

### Checking that no model call leaves

Every lookup a pod makes goes through the cluster's DNS, so its query log shows
which model hosts the install contacts. Add `log` to the CoreDNS Corefile
(beside `errors`), restart CoreDNS, note the time, use each AI feature once,
then read the log of every CoreDNS replica since that time. One replica's log
misses the lookups the others answered, and `--tail=-1` keeps all of each
pod's lines, where `-l` otherwise keeps only the last 10:

```bash
START=2026-01-01T09:00:00Z   # when you started using the features
# Empty when no third-party model host was looked up
kubectl -n kube-system logs -l k8s-app=kube-dns --prefix --tail=-1 --since-time=$START \
  | grep -Ei 'anthropic|openai\.com|openai\.azure|bedrock|aiplatform'
# Your model server's lookups, which show the log captured the calls
kubectl -n kube-system logs -l k8s-app=kube-dns --prefix --tail=-1 --since-time=$START | grep -i ollama
```

Grep for the host in your `baseURL` (for a server on Docker Desktop's host,
`host.docker.internal`). The [egress policy](#egress) is not this evidence:
it limits the ports the pods reach, and still allows 443 to any host, a model
provider's included.

## Security review & image verification

- Complete `docs/DEPLOYMENT_SECURITY_REVIEW.md` with the customer before the
  install ships.
- Verify both images (`image.api`, `image.web`) before mirroring them: each
  is Trivy-gated, SBOM-attested and cosign-signed, the web image for both of
  its platforms (`docs/SUPPLY_CHAIN.md` → "Verifying a published image").
  The web image's scan covers its OS packages, node and the nginx binary
  (from nginx.org's repository). The image runs the stable line with no
  dynamic modules, and a weekly check also compares the pinned version
  against nginx.org's security advisories (`docs/SUPPLY_CHAIN.md`). Record
  the image's nginx version (`nginx -v`) in the review, and any time-boxed
  scan exceptions it shipped with: `.github/actions/image-gate/trivyignore.yaml`
  at the image's commit lists each CVE, why it isn't reachable in the baked
  `nginx.conf`, and when the exception lapses (`docs/SUPPLY_CHAIN.md` →
  "Exceptions").
