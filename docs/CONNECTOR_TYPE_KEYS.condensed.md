# Require a connector type's settings before an install offers it — Condensed design (#1362)

**Issue:** [EnterpriseBT/portal-ai#1362](https://github.com/EnterpriseBT/portal-ai/issues/1362) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Since #1276 an install chooses its connector types with `CONNECTOR_TYPES`, but nothing checks that an offered type can work. Without its OAuth keys, Google Sheets or Microsoft 365 Excel still shows **Connect** and then fails partway through connecting. Under this change, every type the install offers is checked against the settings its flow needs, whether `CONNECTOR_TYPES` names it or is unset. If any setting is missing, the API refuses to boot and `db:upgrade` refuses to run. This touches `apps/api`, the e2e stack script, and the Helm chart and its docs.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Setting parser | `apps/api/src/config/connector-types.config.ts:115` (`ConnectorTypesConfig`) | `active()` parses `CONNECTOR_TYPES`; unset → all five |
| Boot guard | `apps/api/src/index.ts:110-118` | parses the setting; a throw → fatal `CONNECTOR_TYPES_CONFIG_INVALID`, exit 1 |
| Seed | `apps/api/src/services/seed.service.ts:453` | `seedConnectorDefinitions` writes `is_active` from `active()` inside the seed's transaction; a throw rolls back and fails `db:upgrade` |
| OAuth settings | `apps/api/src/environment.ts:180-201` | Google client id/secret/redirect, picker key, project number, `OAUTH_STATE_SECRET`; Microsoft client id/secret/redirect (tenant defaults to `common`) |
| File Upload's bucket | `apps/api/src/environment.ts:361`, checked late at `file-upload-session.service.ts:84` | no bucket → the upload fails at presign |
| Google config | `apps/api/src/services/connector-config.service.ts` | answers `google: null` when keys are missing, so today's failure mode is a dead card |
| ECS (app-dev, prod) | `infra/cloudformation/backend.yml:719-831` | every required setting is wired into the task |
| e2e stack | `packages/e2e/scripts/e2e-stack.sh:86-93` | `npm start` reads `apps/api/.env` locally (keys set); **CI has no `.env`**, so CI e2e has no OAuth keys |
| Unit test env | `apps/api/src/__tests__/setup.ts:9-16` | sets env before the modules load; it has no OAuth keys |
| Helm | `deploy/helm/portalai/values.yaml:155` (`connectors.active: []` = all), README line 629 | keys come from `secrets` or an `existingSecret` the chart can't read |

## Decision — one table of required settings, checked at boot and in the seed

- **The check:** `REQUIRED_SETTINGS: Record<ConnectorSlug, readonly (keyof Environment)[]>` lives in `connector-types.config.ts`:
  - `sandbox` and `rest-api`: none.
  - `file-upload`: `UPLOAD_S3_BUCKET`.
  - `google-sheets`: `GOOGLE_OAUTH_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI`, `GOOGLE_PICKER_API_KEY`, `GOOGLE_CLOUD_PROJECT_NUMBER` and `OAUTH_STATE_SECRET`.
  - `microsoft-excel`: `MICROSOFT_OAUTH_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI` and `OAUTH_STATE_SECRET`.
- `assertOfferedTypesConfigured(active, env = environment)` throws `ConnectorTypesConfigError` for the first failing type, naming every blank setting: `CONNECTOR_TYPES offers google-sheets, but GOOGLE_PICKER_API_KEY, GOOGLE_CLOUD_PROJECT_NUMBER are not set; set them or leave google-sheets out of CONNECTOR_TYPES`. A value that is only whitespace counts as missing.
- **Where it runs:** at boot, in the existing block, right after `active()`, under the same `CONNECTOR_TYPES_CONFIG_INVALID` code. In `seedConnectorDefinitions`, before the upsert, so `db:upgrade` fails with the catalog rows unchanged.
  - Not inside `active()`: per-request callers read that, and a request mustn't fail on boot config.
  - No new `ApiCode`: the refusal is about the same setting, with a message that names the cause.
- **Environments without keys** offer fewer types rather than placeholder keys:
  - `e2e-stack.sh` defaults `CONNECTOR_TYPES` to `sandbox,file-upload,rest-api`. No e2e spec touches an OAuth type, and an exported `CONNECTOR_TYPES` still wins.
  - The unit test setup sets placeholder values for every required setting. Tests run the check with an injected env, so the real one never matters.
  - Integration tests run the seed against the test env, so they use the same placeholders.
- **Helm (revised after code review):** an empty `connectors.active` (the default) renders the keyless types plus each OAuth type whose settings the chart can see, so a default install boots and an install with its keys keeps them on upgrade. With an `existingSecret`, empty renders nothing, so the API offers all five and its boot check names a missing key; such an install lists its types. A listed OAuth type missing a setting is refused, naming `config.X` / `secrets.X`. An OAuth secret in `config` (a ConfigMap) and an unquoted `GOOGLE_CLOUD_PROJECT_NUMBER` (rendered in scientific notation) are refused too.
- **Local setup:** `.env.example` sets `CONNECTOR_TYPES=sandbox,file-upload,rest-api` uncommented, so a fresh copy boots, and `LOCAL_DEVELOPMENT.md` explains the refusal.
- **Release note:** `kind: update`: on a self-hosted install, Google Sheets and Microsoft 365 Excel are offered only once the install has their sign-in keys.

## Plan — 2 slices

**Slice 1 — the check, at boot and in the seed.**
- Files:
  - edit `apps/api/src/config/connector-types.config.ts`, `src/index.ts`, `src/services/seed.service.ts`, `src/__tests__/setup.ts` (placeholders) and `apps/api/.env.example`;
  - add `release-notes/unreleased/1362-connector-type-keys.md` (`kind: none`).
- Tests:
  - `src/__tests__/config/connector-types.config.test.ts`:
    - each type's required settings, with blank and whitespace values;
    - unset `CONNECTOR_TYPES` checks all five;
    - a type left out isn't checked;
    - the message names the type and every missing setting.
  - `src/__tests__/__integration__/services/seed.service.integration.test.ts`: a missing Microsoft key makes the seed throw and leaves the rows unchanged.
  - `npm run test:unit` / `npm run test:integration` with `--testPathPattern`.

**Slice 2 — the e2e stack, Helm and docs.**
- Files:
  - `packages/e2e/scripts/e2e-stack.sh` (the `CONNECTOR_TYPES` default);
  - `deploy/helm/portalai/templates/_helpers.tpl` (a `portalai.connectorTypeSettings` check with `fail`) and the template that includes it;
  - the README "Offering fewer connector types" row and its values table;
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1, if it says a type works without its keys.
- Tests: `node scripts/check-helm.mjs` cases for an offered Google type with and without its keys, and for an `existingSecret` that skips the chart check.

## Smoke (manual, against your dev stack)

1. With `apps/api/.env` as it is (every key set), `npm run dev` boots and the log shows "Connector types resolved" with all five.
2. Blank `MICROSOFT_OAUTH_CLIENT_SECRET` inline (`MICROSOFT_OAUTH_CLIENT_SECRET= npx dotenv -e .env -- npx tsx src/index.ts`). The API exits 1 with "Connector types config is invalid — refusing to start", naming `microsoft-excel` and `MICROSOFT_OAUTH_CLIENT_SECRET`.
3. Same blank value with `CONNECTOR_TYPES=sandbox,file-upload,google-sheets,rest-api`: run `db:seed` with both first (#1276's catalog check refuses a boot whose setting the catalog doesn't match), then boot. It passes every startup check.
4. Same blank value, `npm run db:upgrade`: `UPGRADE FAILED`, with the same message. `connector_definitions.is_active` is unchanged.
5. Blank `UPLOAD_S3_BUCKET`: boot refuses, naming `file-upload`.
6. `npm run --workspace @portalai/e2e e2e:stack:up` with the dev stack stopped: the stack comes up, and its API log lists `sandbox,file-upload,rest-api`. — backend
7. `helm template` with the defaults renders `CONNECTOR_TYPES: "sandbox,file-upload,rest-api"`, and adds `google-sheets` once its settings are set. With `connectors.active: [google-sheets]` and no Google settings it fails with the message; adding the settings, or setting an `existingSecret`, renders (`npm run lint:helm` covers all four). — backend
8. Before the next release, `npx portalops vars describe --env app-dev` and `--env prod` show every required setting present. A blank one would stop the deploy. — manual

## Out of scope

- Checking with the provider that the keys are valid: a network call at boot, and the connect flow already reports a rejected key.
- Offering a type automatically once its keys appear: the setting stays the operator's explicit choice.
