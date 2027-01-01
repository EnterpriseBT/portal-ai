{{- /*
The app's env, shared by the release's ConfigMap/Secret and the hook-scoped
copies the migrate/upgrade hook jobs read (hook-env.yaml, #946). Rendered
twice, so a value lives in one place.
*/ -}}

{{- define "portalai.configData" -}}
DEPLOY_MODE: {{ .Values.deployMode | quote }}
# The system principal: `createdBy` on platform seeds and provisioned
# defaults (#641); without it the API creates no users (#946). Write-once, from
# `portalai.systemId` (#953): an install may set its own, never change it.
SYSTEM_ID: {{ include "portalai.systemId" . | quote }}
# Web config.js selects the auth provider from AUTH_PROVIDER; default it from
# the deploy mode so residency installs get OIDC without a second knob.
AUTH_PROVIDER: {{ if eq .Values.deployMode "residency" }}"oidc"{{ else }}"auth0"{{ end }}
# oidc.* when set, else the bundled issuer's (#946).
OIDC_ISSUER: {{ include "portalai.oidcIssuer" . | quote }}
OIDC_AUDIENCE: {{ include "portalai.oidcAudience" . | quote }}
OIDC_CLIENT_ID: {{ include "portalai.oidcClientId" . | quote }}
# Map basemap for the web config.js (#910); the chart defaults to none, so a
# fresh install sends no tile traffic off the cluster.
BASEMAP_MODE: {{ .Values.web.basemap.mode | quote }}
BASEMAP_STYLE_URL: {{ .Values.web.basemap.styleUrl | quote }}
BASEMAP_STYLE_URL_DARK: {{ .Values.web.basemap.styleUrlDark | quote }}
BASEMAP_ATTRIBUTION: {{ .Values.web.basemap.attribution | quote }}
# The web app's Content-Security-Policy (#1285), rendered by the web image at
# startup from this ConfigMap: basemap origins beyond the style URLs', and
# enforce or report-only.
BASEMAP_HOSTS: {{ join "," (.Values.web.basemap.hosts | default list) | quote }}
CSP_MODE: {{ .Values.web.csp.mode | quote }}
# What the web app calls this install's AI account on each AI result (#1180).
AI_PLATFORM_ACCOUNT_NAME: {{ .Values.web.aiPlatformAccountName | quote }}
# S3-compatible uploads (#567). Composed bundled-vs-external in _helpers.tpl.
UPLOAD_S3_ENDPOINT: {{ include "portalai.s3Endpoint" . | quote }}
UPLOAD_S3_BUCKET: {{ include "portalai.s3Bucket" . | quote }}
UPLOAD_S3_REGION: {{ if .Values.objectStorage.enabled }}"us-east-1"{{ else }}{{ .Values.objectStorage.external.region | quote }}{{ end }}
UPLOAD_S3_FORCE_PATH_STYLE: {{ if .Values.objectStorage.enabled }}"true"{{ else }}{{ .Values.objectStorage.external.forcePathStyle | quote }}{{ end }}
# The install's active connector types (#1276); none listed means the keyless
# types plus each OAuth type whose settings are set (#1362). The upgrade hook
# seeds the catalog from it. A config value wins.
{{- include "portalai.assertConnectorTypeSettings" . }}
{{- $connectorTypes := include "portalai.connectorTypes" . }}
{{- if $connectorTypes }}
CONNECTOR_TYPES: {{ $connectorTypes | quote }}
{{- end }}
# Private hosts REST connections and webhook toolpacks may reach (#1275).
{{- include "portalai.assertOutboundConfig" . }}
{{- with .Values.outbound.allowedPrivateHosts }}
OUTBOUND_ALLOWED_PRIVATE_HOSTS: {{ join "," . | quote }}
{{- end }}
# The public URLs default from the ingress host, where the app and /api
# share one origin (#889, #891). WEB_APP_URL builds invite links;
# PUBLIC_API_BASE_URL is where webhook runtimes call back. An explicit
# config value wins (and renders below, so it isn't written twice); an empty
# one counts as unset, so the default still applies.
{{- $ingressOrigin := "" }}
{{- if and .Values.ingress.enabled .Values.ingress.host }}
{{- $ingressOrigin = printf "%s://%s" (ternary "https" "http" .Values.ingress.tls.enabled) .Values.ingress.host }}
{{- end }}
{{- if and $ingressOrigin (not (get .Values.config "WEB_APP_URL")) }}
WEB_APP_URL: {{ $ingressOrigin | quote }}
{{- end }}
{{- if and $ingressOrigin (not (get .Values.config "PUBLIC_API_BASE_URL")) }}
PUBLIC_API_BASE_URL: {{ $ingressOrigin | quote }}
{{- end }}
{{- range $key, $value := .Values.config }}
{{- if and (ne $key "SYSTEM_ID") (not (and (has $key (list "WEB_APP_URL" "PUBLIC_API_BASE_URL")) (empty $value))) }}
{{ $key }}: {{ $value | quote }}
{{- end }}
{{- end }}
{{- include "portalai.emailConfig" . }}
{{- include "portalai.aiConfig" . }}
{{- include "portalai.jobsConfig" . }}
{{- end }}

{{- /*
Invitation email (#1184) and the sign-up alert (#1230): `email.*` as the API's env. Only set values render,
and a key already in `config` keeps that value (it rendered above). With no
provider, or "off", nothing renders and email is off.
*/ -}}
{{- define "portalai.emailConfig" -}}
{{- $e := .Values.email | default dict }}
{{- $provider := $e.provider | default "" }}
{{- if and $provider (ne $provider "off") }}
{{- $smtp := $e.smtp | default dict }}
{{- $ses := $e.ses | default dict }}
{{- $env := dict "EMAIL_PROVIDER" $provider "EMAIL_FROM" ($e.from | default "") "EMAIL_FROM_NAME" ($e.fromName | default "") "SIGNUP_ALERT_EMAIL" ($e.signupAlertEmail | default "") }}
{{- if eq $provider "smtp" }}
{{- $_ := set $env "SMTP_HOST" ($smtp.host | default "") }}
{{- $_ := set $env "SMTP_PORT" (toString ($smtp.port | default 587)) }}
{{- $_ := set $env "SMTP_SECURITY" ($smtp.security | default "starttls") }}
{{- $_ := set $env "SMTP_USER" ($smtp.user | default "") }}
{{- if eq (toString $smtp.tlsRejectUnauthorized) "false" }}
{{- $_ := set $env "SMTP_TLS_REJECT_UNAUTHORIZED" "false" }}
{{- end }}
{{- else if eq $provider "ses" }}
{{- $_ := set $env "SES_REGION" ($ses.region | default "") }}
{{- $_ := set $env "SES_CONFIGURATION_SET" ($ses.configurationSet | default "") }}
{{- $_ := set $env "SES_EVENTS_TOPIC_ARN" ($ses.eventsTopicArn | default "") }}
{{- end }}
{{- range $key := keys $env | sortAlpha }}
{{- $value := get $env $key }}
{{- if and $value (not (hasKey $.Values.config $key)) }}
{{ $key }}: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{- /*
AI providers (#1176): `ai.*` as the API's env. The lists render as JSON only
when non-empty, the BYO policy only when enabled, each roleDefaults key as its
AI_MODEL_<ROLE>. Nothing set renders nothing, and the API keeps its built-in
Anthropic catalog. A key already in `config` keeps that value. Connections name
the env var holding a secret (in `secrets`), never the secret itself.
*/ -}}
{{- define "portalai.aiConfig" -}}
{{- $a := .Values.ai | default dict }}
{{- $env := dict }}
{{- with $a.connections }}
{{- $_ := set $env "AI_CONNECTIONS" (toJson .) }}
{{- end }}
{{- with $a.catalog }}
{{- $_ := set $env "AI_MODEL_CATALOG" (toJson .) }}
{{- end }}
{{- $byo := $a.byoPolicy | default dict }}
{{- if $byo.enabled }}
{{- $_ := set $env "AI_BYO_POLICY" (toJson (dict "enabled" true "connectionTypes" ($byo.connectionTypes | default list))) }}
{{- end }}
{{- range $role, $id := ($a.roleDefaults | default dict) }}
{{- $_ := set $env (printf "AI_MODEL_%s" (upper $role)) $id }}
{{- end }}
{{- with $a.promptCaching }}
{{- $_ := set $env "AI_PROMPT_CACHING" . }}
{{- end }}
{{- range $key := keys $env | sortAlpha }}
{{- $value := get $env $key }}
{{- if and $value (not (hasKey $.Values.config $key)) }}
{{ $key }}: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end }}

{{- define "portalai.secretData" -}}
# DATABASE_URL / REDIS_URL carry credentials, so they live in the Secret, not
# the ConfigMap. Composed bundled-vs-external in _helpers.tpl.
DATABASE_URL: {{ include "portalai.databaseUrl" . | quote }}
REDIS_URL: {{ include "portalai.redisUrl" . | quote }}
{{- range $key, $value := .Values.secrets }}
{{ $key }}: {{ $value | quote }}
{{- end }}
{{- end }}

{{- /* The Secret the hook jobs load: the operator's, or the chart's hook copy. */ -}}
{{- define "portalai.hookSecretName" -}}
{{- if .Values.existingSecret }}{{ .Values.existingSecret }}{{ else }}{{ include "portalai.fullname" . }}-hook-secret{{ end }}
{{- end }}

{{- /*
Job scheduling (#1459, #1508): `jobs.*` as the API's env. An unset value
renders nothing, so the API's default applies; a key already in `config` keeps
that value. The schema holds each to a whole number from 1 to 2147483647, so
int64 never rewrites a value.
*/ -}}
{{- define "portalai.jobsConfig" -}}
{{- $j := .Values.jobs | default dict }}
{{- $cap := $j.perOrgCap | default dict }}
{{- $env := dict }}
{{- range $key, $value := dict "JOBS_BULK_WORKER_CONCURRENCY" $j.bulkWorkerConcurrency "JOBS_PER_ORG_CAP_BULK" $cap.bulk "JOBS_PER_ORG_CAP_QUERY" $cap.query "JOBS_PER_ORG_CAP_PIPELINE" $cap.pipeline "JOB_ORG_DEFER_MS" $j.orgDeferMs }}
{{- if not (kindIs "invalid" $value) }}
{{- $_ := set $env $key (toString (int64 $value)) }}
{{- end }}
{{- end }}
{{- range $key := keys $env | sortAlpha }}
{{- if not (hasKey $.Values.config $key) }}
{{ $key }}: {{ get $env $key | quote }}
{{- end }}
{{- end }}
{{- end }}
