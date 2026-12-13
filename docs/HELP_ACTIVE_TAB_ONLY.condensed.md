# Help renders every tab's content on each mount — Condensed design (#1292)

**Issue:** [EnterpriseBT/portal-ai#1292](https://github.com/EnterpriseBT/portal-ai/issues/1292) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Core's `TabPanel` sets `hidden` on an inactive panel but always renders its children, so every mount of the Help view renders all 53 glossary entries, 49 FAQs, 41 troubleshooting entries and the version history, whatever tab is open. Opening Help costs that on every visit, growing with the content. In tests, the one real-content mount takes 38 s locally and 56–129 s in CI, which put `HelpView.test.tsx` and `HelpRoute.test.tsx` over the web suite's 120 s ceiling (allowlisted by #1094's refresh). The fix renders only the active Help tab's content. Touches `packages/core` (an opt-in `TabPanel` prop) and `apps/web` (Help uses it; the allowlist entries go).

## Current shape

| Piece | Location | Note |
|---|---|---|
| `TabPanel` | `packages/core/src/ui/Tabs.tsx:104` | `hidden={!active}`, children always rendered; props at `:11` |
| Help panels | `apps/web/src/views/Help.view.tsx:322-430` | five `TabPanel`s; the URL drives `tabIndex` (`useTabs(…, { value: tabIndex })`, `:138`) |
| State that must survive a tab switch | `Help.view.tsx:143-178` | search text and open accordions live in the view, not in the panels, so unmounting a panel loses neither |
| Anchor scroll | `Help.view.tsx:258-267` | a deep link sets the tab and the anchor in one render; the scroll runs a frame later, after the entry's ref registers |
| Other users | `Settings.view.tsx`, `Connector.view.tsx` | keep today's behaviour: Settings holds form state (AI models, org name) in its panels |
| The allowlist | `scripts/test-shards.lib.mjs` (`SUITES.web.ceilingAllowlist`) | two entries citing #1292 |
| Core tests | `packages/core/src/__tests__/ui/Tabs.test.tsx:70` | "should only show active panel content" |

## Decision — an opt-in `keepMounted` on core's `TabPanel`

- **Change `TabPanel`'s default to render only when active:** refused. Settings keeps unsaved form state in its panels, and switching tabs would silently discard it.
- **Conditional rendering inside `Help.view.tsx`** (`{value === TAB_X && …}` in each panel): works, but repeats the rule five times and leaves the next long tabbed view to rediscover it.
- **Chosen: `keepMounted?: boolean` on `TabPanel`, default `true`** (MUI's name for the same switch). With `keepMounted={false}`, an inactive panel still renders its `role="tabpanel"` element, `id` and `aria-labelledby` (each tab's `aria-controls` points at it), hidden and empty. Help passes it on all five panels; Settings and Connector are unchanged.

## Plan — 1 slice

**Files**
- Edit: `packages/core/src/ui/Tabs.tsx`: the `keepMounted` prop and its JSDoc.
- Edit: `packages/core/src/__tests__/ui/Tabs.test.tsx`: with `keepMounted={false}` an inactive panel's content isn't in the DOM while its `tabpanel` element (id, `aria-labelledby`, `hidden`) is; switching tabs mounts it; the default still renders hidden content; axe passes.
- Edit: `apps/web/src/views/Help.view.tsx`: `keepMounted={false}` on the five panels.
- Edit: `apps/web/src/__tests__/HelpView.test.tsx`, `HelpRoute.test.tsx`: only where a test reads another tab's content without opening it. Add one test that the default mount (Getting Started) doesn't render glossary entries, and that a glossary anchor link still opens and scrolls to its entry.
- Edit: `scripts/test-shards.lib.mjs`: remove both `ceilingAllowlist` entries.
- New: `release-notes/unreleased/1292-help-active-tab-only.md`: `kind: fix` ("Help opens faster…").

**Tests**
- `cd packages/core && npm run test:unit -- --testPathPattern 'Tabs'`
- `npm run test:unit --workspace @portalai/web -- --testPathPattern 'HelpView|HelpRoute|Settings.view|Connector.view'`, and record each Help file's time against today's 38 s single test.
- `npm run lint:test-durations` still passes without the allowlist only after the next refresh records the new times. Until then the stale 131 s / 122 s would fail it, so the allowlist stays until this PR's CI run gives the new times, which the PR then writes into `apps/web/src/__tests__/durations.json` for both files (from that run's shard reports, `update-durations`).

## Smoke (manual, against your dev stack)

1. Open Help: Getting Started shows, and the page settles noticeably faster than on `main` (DevTools Performance or the React profiler: one tab's content mounted, not five).
2. Switch to Glossary, FAQ, Troubleshooting and Version history: each lists its entries; type a search, switch tabs and back: the query and any opened accordion are kept.
3. Follow a deep link to an entry on another tab, e.g. `/help?tab=faq#faq-entry-<slug>` from the address bar, and a related-entry link from a troubleshooting entry: each lands on the right tab and scrolls to the entry, opened.
4. Settings: switch tabs with an unsaved AI model choice pending; it's still pending when you come back (Settings keeps its panels mounted).

## Out of scope

- Settings and Connector panels: unchanged.
- Virtualising the long Help lists: not needed once only one tab renders.
