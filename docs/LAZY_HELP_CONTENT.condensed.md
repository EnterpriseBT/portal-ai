# Load the glossary and FAQ text lazily — Condensed design (#1369)

**Issue:** [EnterpriseBT/portal-ai#1369](https://github.com/EnterpriseBT/portal-ai/issues/1369) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Every glossary definition and FAQ answer ships in the web app's entry chunk, so each Help copy change grows the initial download. #1304 raised the bundle baseline to 346,901 B brotli to land one term and one answer. This moves the text into the Help page's lazy chunk and ratchets the baseline down. The fix lands in `packages/core` (the content split); `apps/web` changes only its budget. The issue said "web only", but the cause turned out to be in core.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Glossary text, category enum, labels, entry slug | `packages/core/src/content/glossary.util.ts:33` (`contentEntrySlug`), `:41` (`GlossaryCategory`), `:49` (labels) | One module holds both the always-needed bits and the entries |
| FAQ text, category enum, labels | `packages/core/src/content/faq.util.ts:11` (`FAQCategory`), `:19` (labels) | Same shape |
| Entry-chunk importers of those bits | `apps/web/src/utils/routes.util.ts:1` (both enums), `components/PortalSession.component.tsx:23` (`FAQCategory`), `utils/empty-list-help.util.ts:1` (`contentEntrySlug`) | All load with every page |
| The only reader of the entries | `apps/web/src/views/Help.view.tsx:39-47` via `routes/help.index.tsx` | Already a lazy route chunk |
| Bundle budget | `apps/web/bundle-budget.json` (346,901), `scripts/check-web-bundle.mjs` `SIGNATURES` | |

**Cause (measured; not the issue's hypothesis).** `empty-list-help.util.ts` imports only `contentEntrySlug`, not `glossary-routes.util.ts`. The real cause: every entry is an object with `category: GlossaryCategory.X` (or `FAQCategory.X`). Rollup can't prove a property read on an enum object is free of side effects, so once the entry chunk imports *anything* from `glossary.util` or `faq.util`, it keeps the whole entries array. Troubleshooting entries have no enum `category`, which is why their text already drops out, as the issue noticed. With the split prototyped, the entry chunk held no definition or answer text, and the initial load went from 346,901 B to **328,046 B** (−18,855 B brotli).

## Decision — where the fix goes

- **A. Split core's content modules (chosen).** Move `contentEntrySlug`, `GlossaryCategory`, `FAQCategory` and both label maps into a new text-free `content/help-categories.util.ts`. `glossary.util` and `faq.util` import their enum from it. The barrel exports it, so web and site imports (`@portalai/core/content`) stay as they are. Nothing in the entry chunk then uses `glossary.util` or `faq.util`, and core's `sideEffects: ["*.css"]` lets Rollup drop both modules whole.
- **B. Vite `treeshake.propertyReadSideEffects: false`.** A one-line config change, but app-wide: it tells Rollup that no getter anywhere in the bundle or its dependencies has side effects. That's too broad to hang on a Help copy fix.
- **C. Turn the enums into `as const` objects.** Rollup can see through those, but the enums are used as types across web, site and the API, so the change is far wider than A.

No compat re-export: `contentEntrySlug` moves, and core's own importers (`help-search.util.ts` and the tests) import it from the new module.

## Plan — 1 slice

**Files**
- New `packages/core/src/content/help-categories.util.ts`: the slug, both enums, both label maps, plus a header explaining why they live apart from the text.
- Edit `glossary.util.ts` and `faq.util.ts`: drop the moved blocks, import the enum, and update each header ("imports nothing" becomes "imports only `help-categories.util`").
- Edit `content/index.ts` (export the new module) and `help-search.util.ts` (`contentEntrySlug` from the new module).
- Edit `scripts/check-web-bundle.mjs`: add a `helpText` `SIGNATURES` entry. Its marker is the opening words of the "Connector Definition" definition ("A blueprint describing a type of data source"), so text pulled back into the entry chunk fails the budget check. Its comment says to repoint the marker if that copy changes.
- `apps/web/bundle-budget.json`: ratchet down with `node scripts/check-web-bundle.mjs --write-baseline`.
- `release-notes/unreleased/1369-lazy-help-content.md`: `kind: none` (no visible behaviour change).

**Tests**
- `packages/core/src/__tests__/content/content-purity.test.ts`: add `help-categories.util.ts` to the expected file list (it imports nothing).
- `glossary.util.test.ts`, `faq.util.test.ts`, `help-search.util.test.ts`, `troubleshooting.util.test.ts`: import the moved names from `help-categories.util`.
- Runs: `npm run test:unit --workspace=packages/core -- --testPathPattern content`, `npm run test:unit --workspace=apps/web -- --testPathPattern 'glossary-routes|empty-list-help|Help|permission-copy'`, `npm run lint:web-bundle` (the self-test plus the new signature), and the site build (it renders the glossary and FAQ from the barrel).

## Smoke (manual, against your dev stack)

1. `npm run build --workspace=packages/core && npm run build --workspace=apps/web`. Then `grep -c "A blueprint describing a type of data source" apps/web/dist/assets/index-*.js`: 0 for the entry script that `dist/index.html` names. The same grep finds the text in the `help.index-*.js` chunk.
2. `npm run lint:web-bundle`: within budget at the new baseline, and no `helpText` signature in the initial load.
3. Dashboard with an empty list (e.g. no favorites): its help link opens Help on the right glossary or FAQ entry.
4. Help → Glossary: entries render with category chips, and a routed term (e.g. "Curated View") links to its page. Help → FAQ: category filters work, and `#faq-entry-<slug>` deep links expand the entry.
5. Help search finds an FAQ by its alias ("bulk delete"), and a portal's `platform_help` answer links to the same Help entry.
6. `npm run build --workspace=apps/site`: the glossary and FAQ pages build and show the same entries.

## Out of scope

- Troubleshooting text (already lazy) and the release-notes records (bundled for the update notice by design).
- The marketing site's bundle (static pages, no client JS for this content).
- Lowering `HELP_CORPUS`'s cost on the Help page itself.
