# Escape the site's JSON-LD — Condensed design (#1301)

**Issue:** [EnterpriseBT/portal-ai#1301](https://github.com/EnterpriseBT/portal-ai/issues/1301) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The marketing site writes each page's structured data with `JSON.stringify`, straight into a `<script type="application/ld+json">` block. `JSON.stringify` leaves `<` as is, so a string value containing `</script>` (or `<!--`) ends the block early in the HTML. The rest of the value is then parsed as markup. Plan names, prices and FAQ copy all reach these blocks. `verify-pages` catches the broken block and fails the build, so nothing has been published broken. But one legitimate name with `</` would stop every site build, and the escaping shouldn't rely on a post-build check. Only `apps/site` changes.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The only JSON-LD writer | `apps/site/src/layouts/Base.astro:82-89` | `set:html={JSON.stringify(item)}` per `jsonLd` item, inside `<script is:inline type="application/ld+json">` |
| Callers | `jsonLd={jsonLd}` in `pages/{index,pricing,features,security,contact,terms,privacy}.astro`, `pages/use-cases/{index,[slug]}.astro`, `layouts/Page.astro:27` | They pass plain objects; none serializes on its own |
| Post-build check | `apps/site/scripts/verify-pages.mjs:138-157` | Extracts each block, `JSON.parse`s it, and fails on a parse error or a missing `@context`/`@type` |
| Data reaching it | Plan names and prices on `/` and `/pricing/` (snapshot); FAQ answers (core `faq.util.ts`); use-case copy | Plan names are set by operators through `portalops tier` |

## Decision: where and how to escape

- **A. Escape in `Base.astro` inline.** This is a one-line change, but the escape can't be unit-tested apart from a build.
- **B. A tiny `serializeJsonLd(value)` in `apps/site/src/lib/json-ld.ts`, used by `Base.astro`.** It runs `JSON.stringify`, then replaces `<`, `>` and `&` with `<`, `>` and `&`, and U+2028/U+2029 with ` `/` `.
- **C. Strip or reject such characters upstream** (in the contract or in `portalops`). This blocks legitimate names ("R&D", "A < B"), and the contract isn't the problem.

**Decision: B.**
- These are JSON's own `\u` escapes, so the block stays valid JSON and parses back to the identical value. Crawlers read the same data.
- No `<`, `>` or `&` survives inside the block, so nothing in it can close the script or open a comment.
- It's a pure function in `src/lib`, like the site's other helpers, so it's unit-testable without a build.
- `verify-pages` also gains a cheap belt-and-braces check: a JSON-LD block body containing a raw `<` fails the build.

## Plan: one slice

**Files**
- New: `apps/site/src/lib/json-ld.ts`, exporting `serializeJsonLd(value: unknown): string`.
- New: `apps/site/src/lib/__tests__/json-ld.test.ts`.
- Edit: `apps/site/src/layouts/Base.astro`, to use `set:html={serializeJsonLd(item)}`.
- Edit: `apps/site/scripts/verify-pages.mjs`, to fail on a raw `<` inside a block, with a message naming the route.
- No release note: `apps/site` isn't one of the paths `lint:release-notes` covers, and nothing a visitor sees changes.

**Tests** (`cd apps/site && npm run test:unit -- --testPathPattern json-ld`), written first:
1. A name `</script><img src=x onerror=alert(1)>` serializes with no `<`, `>` or `/script>` adjacency, and `JSON.parse` returns the original object.
2. `<!--`, `&` ("R&D") and U+2028/U+2029 come out escaped and round-trip unchanged.
3. Ordinary values (numbers, nested arrays, unicode like "é") match `JSON.stringify` exactly apart from the escaped characters.

Then run the site `build` (with `verify-pages`), `lint`, `type-check` and `format:check`.

## Smoke (manual, against your dev stack)

1. `npm run build -w @portalai/site` in fixture mode ends with `verify-pages — 12 pages OK`. Each page's JSON-LD is unchanged in meaning: compare `/pricing/`'s `offers` with a build from `main`.
2. Copy the local site-config payload and set one plan's `displayName` to `</script><img src=x onerror=alert(1)>`. Serve the copy (`python3 -I -m http.server 3009 --bind 127.0.0.1` in its folder) and build with `SITE_CONFIG_URL=http://127.0.0.1:3009/<file>.json`. The build **succeeds**:
   - `grep -c '</script><img' apps/site/dist/pricing/index.html` prints `0`;
   - the block contains `</script>`;
   - the card shows the name as text.
3. In that build, Google's Rich Results Test (or `JSON.parse` of the block in the browser console) reads the offer's `name` back as `</script><img src=x onerror=alert(1)>`. — manual
4. Set a plan's name to `R&D Plan` and rebuild. The pricing card shows "R&D Plan", and the JSON-LD parses back to `R&D Plan`.
5. Stop the server and rebuild from the local API, so `dist` holds the real site again.

## Out of scope

- Validating plan names in `portalops tier` or in the contract. Names with `<` or `&` are legitimate, and escaping at output is the fix.
- Other `set:html` uses: the icon SVGs (#1183) come from registry and core assets, never payload text, and the theme script inlines constants.
