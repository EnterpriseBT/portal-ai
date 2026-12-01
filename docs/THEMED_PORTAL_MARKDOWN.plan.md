# Themed portal markdown — Plan

**Builds core's themed `Markdown` element by element against real `react-markdown`, then the theme rules and the portal wiring, then web's highlighting seam, the glossary migration and the guard. TDD-sequenced.**

Spec: `docs/THEMED_PORTAL_MARKDOWN.spec.md`. Discovery: `docs/THEMED_PORTAL_MARKDOWN.discovery.md`. Issue: #1138. It builds on the shipped `registerBlockRenderer` seam, `codeBlockRules` (#799) and `HighlightedCode`.

There are 7 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1138-themed-portal-markdown`**: one feature, one PR (per `CLAUDE.md` → "Phase = commit, not PR").

Run each package's tests with `--testPathPattern` on the touched files, never raw jest:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice follows the same loop:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` and `npm run format` at the boundary.
5. Commit, then move to the next slice.

Any slice that edits core also runs the **full root `npm run build`** before its commit, because web reads core's `dist` and core needs `.js` on relative imports.

**Sequencing rationale**
- **1 — `Markdown` skeleton.** It proves the riskiest assumption first: that core's Jest loads ESM-only `react-markdown` unmocked. Every later core slice depends on that.
- **2–4 — the element map.** Inline and block elements, then tables and code, then footnotes. Each is self-contained inside `Markdown`, and nothing else calls `Markdown` yet.
- **5 — theme rules and `renderText`.** Styles and portal wiring together, so the portal never shows the new markup unstyled. The axe test moves to the full fixture under both themes here.
- **6 — web highlighting and pin tiles.** Needs the registration (3) and `headingBase` on `ContentBlockRenderer` (5).
- **7 — glossary, guard and docs.** The guard can only go green once the glossary no longer imports `react-markdown`.

---

## Slice 1 — `Markdown` skeleton: headings, text, root

`Markdown` renders through real `react-markdown` + `remark-gfm`, with demoted headings, paragraphs (with density), `br` / `em` / `strong` / `del`, and the root attributes. The helpers come with it.

**Files**

- New: `packages/core/src/ui/Markdown.tsx`. Contains:
  - `Markdown`;
  - `markdownHeadingLevel`, `isExternalHref`;
  - the `MarkdownProps` / `MarkdownHeadingBase` types;
  - the element map for headings, `p` and inline elements;
  - the `data-markdown` / `data-density` / `data-tone` root.
- Edit: `packages/core/src/ui/index.ts`, to export `./Markdown.js`.
- New: `packages/core/src/__tests__/ui/Markdown.test.tsx` and `packages/core/src/__tests__/ui/markdown-helpers.test.ts`.

**Steps**

1. **Tests:** spec headings (3), text (3), root attributes (1), and `markdown-helpers` (4). Add one axe case on a headings-and-text fixture now, because `component-axe.guard` requires it as soon as `Markdown.test.tsx` exists. Run them; they fail.
2. **Implement.** First confirm the suite imports the real `react-markdown`. If core's ESM Jest can't load it, add a core-only `transformIgnorePatterns` exception for `react-markdown|remark-*|micromark*|mdast*|unist*|hast*|…` and record why in `jest.config.js`. Then build the skeleton. Green.
3. Lint, type-check, and the root build.

**Done when:** 12 core cases pass on real markdown, `component-axe.guard` is green, and nothing calls `Markdown` yet.

**Risk:** the ESM loading. If it needs a long transform list, keep it core-only and commented.

---

## Slice 2 — Links, images, lists, task lists, blockquotes, inline code

**Files**

- Edit: `packages/core/src/ui/Markdown.tsx`:
  - `a` → MUI `Link`, external getting new tab + `VisuallyHidden`;
  - `img` → link;
  - native `ul` / `ol` / `li` with `start`;
  - task checkboxes left native and disabled;
  - native `blockquote`;
  - inline `code` → `Typography component="code" variant="monospace"`.
- Edit: `Markdown.test.tsx`.

**Steps**

1. **Tests:** spec links (4), images (3), lists (3), blockquote and inline code (2). Run them; they fail.
2. **Implement.** Keep the default `urlTransform`: the `javascript:` cases prove it's still on. Green.
3. Lint, type-check, and the root build.

**Done when:** 24 core cases pass, and no fixture produces an `img` element.

**Risk:** separating inline from block code in react-markdown v9 (no `inline` prop). Decide by whether the parent is `pre`, which is handled in slice 3. Here, `code` outside `pre` is inline.

---

## Slice 3 — Tables, code blocks, `hr`, and the code-renderer seam

**Files**

- Edit: `packages/core/src/ui/Markdown.tsx`:
  - `table` → named focusable `TableContainer` + MUI `Table*`, with `th` `scope="col"`, `align` passed through, and the region name taken from the first header cell's text;
  - `pre` → the registered renderer or the fallback `pre[data-code-block]` region;
  - `hr` → `Divider`;
  - `registerMarkdownCodeRenderer` and the `MarkdownCodeProps` / `MarkdownCodeRenderer` types.
- Edit: `Markdown.test.tsx`.

**Steps**

1. **Tests:** spec code (4), tables (4), `hr` (1). Reset the registration in `afterEach` (`register…(null)`). Run them; they fail.
2. **Implement.** Read the fence language from the child `code`'s `language-*` class, and trim the trailing newline. Green.
3. Lint, type-check, and the root build.

**Done when:** 33 core cases pass.

**Risk:** module-level registration leaking between test files. Always reset it in the test.

---

## Slice 4 — Footnotes and robustness

**Files**

- Edit: `packages/core/src/ui/Markdown.tsx`:
  - `remarkRehypeOptions` with a `useId`-derived `clobberPrefix` (non-alphanumerics stripped);
  - `footnoteLabelTagName: "p"` plus the `sr-only` class.
- Edit: `Markdown.test.tsx`.

**Steps**

1. **Tests:** spec footnotes (2), including two instances with no duplicate ids. Safety and robustness (3): raw HTML shows as text, an unclosed fence renders, empty source renders. Run them; they fail (the duplicate-id case and possibly others).
2. **Implement.** Green.
3. Lint, type-check, and the root build.

**Done when:** 38 core cases pass, and two `Markdown` instances never share an id.

**Risk:** none beyond making sure the prefix is valid in an `href` fragment.

---

## Slice 5 — Theme rules and portal wiring

Styles and wiring land together, so portal answers switch to the new markup already themed.

**Files**

- Edit: `packages/core/src/ui/ThemeProvider.tsx`: add `markdownRules(palette)` and spread it into `a11yComponents()`'s `MuiCssBaseline` beside `codeBlockRules`.
- Edit: `packages/core/src/assets/themes/brand-theme.json` and `brand-theme-dark.json`. Add the literal `[data-markdown]` rules (spacing, lists, task items, blockquote padding, inline-code shape, `.sr-only`, compact, `example` tone), plus the `[data-code-block]` Space Mono font.
- Edit: `packages/core/src/ui/ContentBlockRenderer.tsx`: `BlockRenderContext.headingBase` and the `ContentBlockRendererProps.headingBase` prop; `renderText` renders `<Markdown … headingBase={ctx?.headingBase} />`.
- New: `packages/core/src/__tests__/ui/theme-markdown.test.ts`.
- Edit:
  - `packages/core/src/__tests__/ui/ContentBlockRenderer.test.tsx`: drop the react-markdown mock for the text case, or keep it for the other cases and assert `data-markdown`;
  - `Markdown.test.tsx`: the axe case becomes the full-element fixture under `brand` and `brand.dark` (2).
- New: `packages/core/src/stories/Markdown.stories.tsx`, the full fixture.

**Steps**

1. **Tests:** `theme-markdown` (3), `ContentBlockRenderer` (2), axe in both themes (2). Run them; they fail.
2. **Implement.** Green. Then run `theme-contrast.test.ts` unchanged (no new tokens) and the core `ui/` suite.
3. Lint, type-check, and the root build. Then run the web suites that render portal blocks: `PortalMessage`, `PortalSession`, `PinnedResultContent`, `DashboardWorkbench` and `PortalView`. Web stubs react-markdown, so they should stay green unchanged.

**Done when:**
- 45 core cases pass;
- a portal text block renders through `Markdown` with `h2`-based headings;
- web's portal suites are green.

**Risk:**
- `MuiCssBaseline` mixes the JSON's object with `a11yComponents()`'s, as `codeBlockRules` already does. Confirm both sets of keys survive the merge (`theme-markdown` asserts it).
- `HighlightedCode`'s `sx` font still wins until slice 6 removes it. The doubled attribute selector already outranks `sx` for colours; check that the font also takes effect.

---

## Slice 6 — Web highlighting adapter, languages, pin tiles

**Files**

- New: `apps/web/src/utils/markdown-code-renderer.util.tsx`, with `registerMarkdownCodeHighlighting()` and `toHighlightLanguage()`.
- Edit: `apps/web/src/main.tsx`, to call it beside the other registrations.
- Edit: `apps/web/src/components/HighlightedCode.component.tsx`, to register `sql` / `bash` / `yaml`, widen `HighlightLanguage`, and remove the `sx` `fontFamily`.
- Edit:
  - `PinnedResultContent.component.tsx`: a `headingBase` prop, threaded through;
  - `FavoritePinTile.component.tsx`: passes `headingBase={3}`.
- New: `apps/web/src/__tests__/markdown-code-renderer.util.test.tsx`.
- Edit: `HighlightedCode.test.tsx`, `PinnedResultContent.test.tsx`, `FavoritePinTile.test.tsx`.

**Steps**

1. **Tests:** the adapter (4, axe included), `HighlightedCode` languages (3), pins (2). Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check. Run the touched web tests and `guard` tests.

**Done when:**
- 9 web cases pass;
- fenced code in an answer is highlighted in the app's code colours (walked in smoke);
- a pin tile's answer headings start at `h3`.

**Risk:** `HighlightedCode`'s existing callers change to Space Mono. That's intended (spec Risks); look at them in smoke.

---

## Slice 7 — Glossary migration, guard, docs

**Files**

- Edit: `apps/web/src/components/GlossaryList.component.tsx`. Remove `GlossaryProse` and its `sx`; render `<Markdown density="compact" />`, plus `tone="example"` for examples. Drop the `react-markdown` import.
- Edit: `apps/web/src/__tests__/GlossaryList.test.tsx`, and `stories/GlossaryList.component.stories.tsx` if its fixtures need it.
- New: `apps/web/src/__tests__/markdown-renderer.guard.test.ts`.
- Edit:
  - `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: 1.3.1, 2.4.4, the evaluated-build note on new-window links, and the report date;
  - `CLAUDE.md`, Accessibility Requirements: the `Markdown` line.

**Steps**

1. **Tests:** glossary (2) and guard (1). The guard fails until the glossary drops its import. Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check. Run `lint:doc-pointers` and the web guard tests (`permission-copy` scans `docs/`).

**Done when:**
- 3 web cases pass;
- `apps/web/src` imports `react-markdown` only from its test mock;
- the docs describe the shipped behaviour.

**Risk:** the glossary gaining GFM. Read every entry in smoke for accidental tables or strikethrough.

---

## Sequence summary

| # | Lands | Cases | Gate |
|---|---|---|---|
| 1 | `Markdown` skeleton + helpers (real react-markdown in core Jest) | 12 | core tests + axe guard + root build |
| 2 | Links, images, lists, tasks, quotes, inline code | 12 | core tests |
| 3 | Tables, code regions, `hr`, code-renderer seam | 9 | core tests |
| 4 | Footnotes (per-instance prefix), robustness | 5 | core tests |
| 5 | Theme rules + `renderText` + `headingBase` + full-fixture axe (both themes) | 7 | core + web portal suites + root build |
| 6 | Web highlighting adapter, sql/bash/yaml, pin tile `h3` | 9 | web tests |
| 7 | Glossary on `Markdown`, the guard, ACR + `CLAUDE.md` | 3 | web tests + doc-pointers |

That's 57 cases in all; the spec estimated about 56, and slice 1 adds an early axe case.

## Cross-slice notes

- **Web's react-markdown stub stays** (`apps/web/jest.config.js:65-68`). After slice 5, web renders `Markdown` from core's `dist`, which imports `react-markdown`, and the stub replaces it. Web tests therefore see raw source text, as today. Web asserts wiring and attributes only; rendered markup is core's to test.
- **The registration is module state.** Core tests reset it. Web registers once in `main.tsx`, and its test registers and unregisters explicitly.
- **No palette tokens are added**, so `theme-contrast.test.ts` stays unchanged. If smoke finds a rule below AA, add the token there and in both JSONs in the same slice.
- **Before each commit that edits core, rebuild:** the root build, or `npm run build --workspace=packages/core`. That covers stale `dist` for web, and the API dev server needs a restart only if API code imports `ui` (it doesn't).
- **Doc sync** (slice 7): the ACR and `CLAUDE.md`. Help content isn't affected: entries keep their text, and only the glossary's rendering changes.
- **Smoke** (`/smoke` after slice 7) walks:
  - an answer exercising every element, in both themes;
  - phone-width scrolling;
  - highlighted fences;
  - a footnote round trip;
  - the glossary read-through;
  - `HighlightedCode`'s other callers in Space Mono.

## Next step

Implementation starts on `feat/1138-themed-portal-markdown` with slice 1, tests first, one commit per slice, once discovery, spec and plan are confirmed.
