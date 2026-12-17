# Link the glossary's "Found on" line to the page — Condensed design (#1393)

**Issue:** [EnterpriseBT/portal-ai#1393](https://github.com/EnterpriseBT/portal-ai/issues/1393) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** In Help → Glossary, a term with an in-app page shows "Found on" followed by the route as plain text: "/views", or "/settings?tab=organization#ai-models" for AI Model and Provider Account. A reader can't follow it. This change makes the line a router link named after the page ("Views", "Settings → AI models"). Only `apps/web` changes. Core's `GlossaryEntry` and the marketing site stay as they are.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Term → route map | `apps/web/src/utils/glossary-routes.util.ts:18` (`GLOSSARY_PAGE_ROUTES`) | Values are `ApplicationRoute` or `AI_MODELS_SETTINGS_HREF`; no names |
| Re-attach at read time | `glossary-routes.util.ts:76` (`withPageRoutes`) | Sets core's `pageRoute?: string` (`packages/core/src/content/glossary.util.ts:28`) |
| "Found on" render | `apps/web/src/components/GlossaryList.component.tsx:133-143` | `<Typography>{entry.pageRoute}</Typography>` |
| Caller | `apps/web/src/views/Help.view.tsx:81,563` | `withPageRoutes(GLOSSARY_ENTRIES)` → `GlossaryList` |
| Page names | `apps/web/src/components/SidebarNav.component.tsx:43-98` (`NAV_ITEMS` labels: "Views", "Pinned Results", "Column Definitions"…), `:285` ("Settings") | The names the user already sees |
| Section link | `apps/web/src/utils/routes.util.ts:68` (`AI_MODELS_SETTINGS_HREF`); section titled "AI models" (`AiModelsSection.component.tsx:320`) | |
| Link component | `apps/web/src/components/RouterLink.component.tsx` | Splits `?`/`#` into `search`/`hash` (#1059), so the AI section href works as is |

## Decision — where a page's name lives

- **A. Add `pageLabel` to core's `GlossaryEntry`.** It's beside `pageRoute`, but it's a core type change for a web-only fact, and the site would carry a field it never fills.
- **B. Derive names from `NAV_ITEMS` at render time.** No duplication, but the glossary util would import a component file, and Settings and the AI section aren't nav items, so they'd need special cases anyway.
- **C. A web-side page table (chosen).** `glossary-routes.util.ts` gains `GLOSSARY_PAGES`: one `{ href, label }` per destination (Connectors, Entities, Column Definitions, Entity Groups, Tags, Stations, Views, Toolpacks, Pinned Results, Jobs, Settings, Settings → AI models). `GLOSSARY_PAGE_ROUTES` maps each term to one of those pages. `withPageRoutes` returns `RoutedGlossaryEntry` (`GlossaryEntry & { pageLabel?: string }`), setting both `pageRoute` and `pageLabel`. A test holds each nav destination's label equal to its `NAV_ITEMS` label, so renaming a sidebar item can't leave the glossary on the old name.

`GlossaryList` renders "Found on" with an MUI `Link` (`component={RouterLink}`, `href={entry.pageRoute}`) whose text is `entry.pageLabel`. If no name is mapped it falls back to the route, which can't happen for mapped terms; the test pins that. The props type becomes `RoutedGlossaryEntry[]`.

## Plan — 1 slice

**Files**
- `apps/web/src/utils/glossary-routes.util.ts`: `GLOSSARY_PAGES`, term map values become pages, `RoutedGlossaryEntry`, `withPageRoutes` sets `pageLabel`.
- `apps/web/src/components/GlossaryList.component.tsx`: the "Found on" link; props `RoutedGlossaryEntry[]`.
- `apps/web/src/views/Help.view.tsx`: the `glossaryEntries` prop type follows.
- `apps/web/src/stories/GlossaryList.component.stories.tsx`: story entries gain `pageLabel`.
- `release-notes/unreleased/1393-glossary-found-on-link.md`: `kind: update`, "In Help, a glossary term's "Found on" page is now a link."

**Tests**
- `apps/web/src/__tests__/GlossaryList.test.tsx`: "Found on" is a link with name "Connectors" and href `/connectors`. Following it navigates (the test router's location changes). The AI section entry's link has name "Settings → AI models". The existing "omits 'Found on'" test stays. The axe check stays.
- `apps/web/src/__tests__/glossary-routes.util.test.ts`: every mapped term gets both `pageRoute` and `pageLabel`. Each destination that is a nav item has the same label as `NAV_ITEMS`. AI Model gets "Settings → AI models".
- Run: `npm run test:unit --workspace=apps/web -- --testPathPattern 'GlossaryList|glossary-routes|Help'`, plus `type-check` and `lint` for web.

## Smoke (manual, against your dev stack)

1. Help → Glossary, expand "Curated View": "Found on" reads **Views** as a link. Click it and you're on `/views`, client-side with no full reload.
2. Back to Help, expand "AI Model": the link reads **Settings → AI models**. Follow it with the keyboard (Tab to it, Enter): Settings opens on the Organization tab with the AI models section in view.
3. Expand a term with no page (e.g. "Command Palette"): there's no "Found on" line.
4. Expand "Pinned Result": the link reads **Pinned Results** (the sidebar's name) and goes to `/portal-results`.
5. Marketing site (`:3002/features/`, which renders the glossary): no "Found on" lines, unchanged.

## Out of scope

- Routes for terms that have none today; links from FAQ or troubleshooting entries; the "Related" term buttons (all per the issue).
