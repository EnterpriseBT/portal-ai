# Connector icons ship with the app — Condensed design (#1277)

**Issue:** [EnterpriseBT/portal-ai#1277](https://github.com/EnterpriseBT/portal-ai/issues/1277) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc). Epic child of #1175, branched off `epic/ai-model-control`, since it follows #1269's pattern, which lives there.

**Why.** Every connector card loads its icon from `res.cloudinary.com`, because the seed stores a Cloudinary URL in `connector_definitions.icon_url` and the web app hands it to an `<img>`. Each viewer's browser therefore tells Cloudinary its IP address and user agent: a third party missing from the public subprocessor list, and one a residency install can't switch off. The icons are the project's own line drawings (five SVGs, 0.7–1.5 KB, no scripts or external references), so they ship with the app as #1269's provider logos do, and the database stops holding an icon URL at all. Packages: core, web, api.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Stored URL | `apps/api/src/db/schema/connector-definitions.table.ts:35` | `icon_url text`, nullable |
| Seeded URLs | `apps/api/src/services/seed.service.ts:464-556` | one Cloudinary URL per built-in definition, upserted every boot |
| Model / docs | `packages/core/src/models/connector-definition.model.ts:27`, `apps/api/src/config/swagger.config.ts:1294` | `iconUrl: string \| null` |
| Rendering | `ConnectorDefinition.component.tsx:94`, `ConnectorInstance.component.tsx:117` | `<Avatar src={iconUrl}>`, first-letter fallback when null |
| Precedent | `packages/core/src/ui/Icon.tsx:131,270-282`, `ProviderMark.tsx` | brand SVGs as `IconName`s, one lazily loaded module (bundle budget) |
| Fixtures | 94 `iconUrl: null,` lines across api integration tests, plus web/core tests and a story | |

## Decision — what the icon is keyed on

- **Keep `icon_url`, seed it with app-relative paths.** Smallest change, but the column still invites a remote URL back, and a residency operator's own definition rows would reintroduce the call.
- **Keep the column, stop seeding it, draw by slug.** A dead field in the model and API.
- **Drop `icon_url` and draw by slug (chosen).** The definition's `slug` already names the connector; the icon is an app asset for that slug, so no stored value can point a browser elsewhere. The model, swagger, seed and fixtures lose the field, and an unknown slug keeps today's first-letter avatar. The column itself goes in two steps (expand/contract, as #1117 then #1118): this PR removes it from the Drizzle table so nothing reads or writes it, and a follow-up's migration drops it once this has shipped. Dropping it here would break the API tasks still running the old code during a deploy, since their selects name the column.

## Plan — 1 slice

**Files**
- `packages/core/src/assets/icons/connector-{sandbox,file-upload,google-sheets,microsoft-excel,rest-api}.svg` (new): the five files, minus their fixed `width`/`height` and their `<title>` (the card's title names the connector, as `bedrock.svg`'s was removed in #1269), plus `CONNECTOR_ICONS.md` beside them.
- `packages/core/src/ui/ConnectorMark.tsx` (new, lazy like `ProviderMark`), `Icon.tsx` (five `IconName.Connector*` entries), and a `connectorIconName(slug)` export (`IconName | null`).
- `ConnectorAvatar.component.tsx` (new, pure UI): `<Icon>` in the avatar when the slug has one, else the letter; `ConnectorDefinition.component.tsx` and `ConnectorInstance.component.tsx` render it.
- `connector-definitions.table.ts`, `connector-definition.model.ts`, `swagger.config.ts`, `seed.service.ts`: the field goes. No migration: the column stays, unread, until the follow-up drops it.
- Fixtures: delete each `iconUrl: null,` line; diff the test names before and after so no test is lost.
- `release-notes/unreleased/1277-connector-icons.md` (`kind: fix`).

**Tests** (`npm run test:unit` with `--testPathPattern`): core `Icon.test.tsx` (each connector name draws, unknown slug → null), web `ConnectorDefinition.test.tsx` (a known slug draws the icon with no `img` request, an unknown one the letter), `subprocessor-browser-egress.guard.test.ts` still green; integration suite in CI.

## Smoke (manual, against your dev stack)

1. `npm run dev`; the API boots and the seed runs with no error. — backend
2. The API's connector-definition responses carry no `iconUrl`. — backend
3. Connectors page: all five definition cards show their icons, in both themes.
4. A connector instance card (e.g. Sandbox) shows the same icon.
5. Browser network panel on both pages: no request to `res.cloudinary.com`, or any host but the app's and the API's.

## Out of scope

- Icons for operator-added connector definitions: none exist; a new built-in connector adds its SVG with its seed entry.
- Other remote URLs in seed data: the issue's evidence found none besides these.
