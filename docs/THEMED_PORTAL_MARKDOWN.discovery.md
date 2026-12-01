# Themed portal markdown — Discovery

**Issue:** [EnterpriseBT/portal-ai#1138](https://github.com/EnterpriseBT/portal-ai/issues/1138)

**Why this exists.** An agent's answer in a portal renders as bare HTML. `renderText` hands the block to `<ReactMarkdown remarkPlugins={[remarkGfm]}>` with no element mapping, so headings, tables, links, quotes and code get browser defaults instead of the theme's fonts (Fraunces, Exo 2, Space Mono), its palette, its dark mode and its focus ring. It is also an accessibility defect: an answer's `# Heading` is a second `h1`, which breaks the shell's one-`h1` contract (#797). That contract is the evidence the conformance report's 1.3.1 row rests on. The Help glossary has the opposite problem: it styles its markdown with an ad hoc `sx` block in `apps/web`, which the theme rule forbids.

This is the one themed markdown renderer in core that every surface renders agent or help prose through. It is made of MUI elements styled by the theme, with a seam where web adds syntax highlighting.

## The current shape

### Where markdown renders today

| Surface | Path | Today |
|---|---|---|
| Portal text block (persisted) | `packages/core/src/ui/ContentBlockRenderer.tsx:57-61`, via `apps/web/src/components/PortalMessage.component.tsx:254-266` | bare `ReactMarkdown` + `remark-gfm`, inside `Box overflow: auto` (`:251`) |
| Portal text block (streaming) | `apps/web/src/components/PortalSession.component.tsx:138-153` | the same renderer, no `blockRef` |
| Pinned text result | `apps/web/src/components/PinnedResultContent.component.tsx:38-46` (page `views/PinnedResultDetail.view.tsx:256`) | the same renderer |
| Help glossary | `apps/web/src/components/GlossaryList.component.tsx:24-67` (`GlossaryProse`) | `ReactMarkdown` **without** GFM, styled by an `sx` block (`& p`, `& code`, `& pre`, `& strong`) |

Not markdown, and staying that way:
- FAQ and Troubleshooting render plain `body2` (`FAQEntryAccordion.component.tsx:60-62`, `TroubleshootingEntryAccordion.component.tsx:61,67`).
- The `help` block is deliberately plain text (`HelpBlock.component.tsx:28-31`).
- `apps/site` renders no markdown. Glossary and FAQ text reach it only as JSON-LD (`apps/site/src/lib/jsonld.ts:73-80,103-117`).

### The renderer and its extension points

- **Block dispatch.** It goes through a module-level registry: `registerBlockRenderer` (`ContentBlockRenderer.tsx:90-95`), `hasBlockRenderer` (`:98`), and `ContentBlockRenderer` (`:111-119`) looks up `block.type`.
- **Web registers whole blocks at bootstrap.** help, invitation, geo, d3, and data-table (which overrides core's) (`apps/web/src/modules/TableWidget/utils/register.util.tsx:17`).
- **No markdown-level seam exists.** `ContentBlockRendererProps` (`:102-109`) holds only `block`, `blockRef` and `dataUpdatedAt`.
- **Dependencies.** Core lists `react-markdown ^9.0.1` and `remark-gfm ^4.0.0` as peer and dev dependencies (`packages/core/package.json:88-89,119-120`). Web adds `highlight.js ^11.11.1` (`apps/web/package.json:37,44,46`).

### Theme building blocks

- `buildTheme` (`packages/core/src/ui/ThemeProvider.tsx:24-30`) merges the JSON with `a11yComponents(palette)` (`:325-423`). That function owns the focus ring (MuiButtonBase, and MuiLink `:356-358`) and object-form overrides; a function-form `root` would replace the JSON's (`:321-324`).
- `codeBlockRules` (`:88-123`) styles `[data-code-block]` with `palette.code` and the `.hljs-*` token colours. It is applied in `MuiCssBaseline` (`:336-352`). Only web's `HighlightedCode.component.tsx:118` sets the attribute.
- Typography lives in `brand-theme.json` (about `:197-310`), with the dark theme identical:
  - h1–h6: Fraunces;
  - body: Exo 2;
  - `code` / `monospace` variants: Space Mono 0.875rem.
- The JSONs have `MuiTableHead` / `MuiTableBody` (`:609-635`), `MuiDivider` and `MuiList`, but **no** `MuiLink` and no `MuiTable` / `MuiTableContainer`.
- `theme-contrast.test.ts` holds every token at AA. Code tokens are checked at `:265`, and parity between the themes at `:335-352`. A new token means a palette type entry (`src/types/theme.ts`), both JSONs, a ratio test, and a parity test if it starts a new group.

### Code highlighting (web)

- `HighlightedCode.component.tsx:35-62` takes `code`, `label` (which names its scroll region), `language?`, `fontSize`, `maxHeight` and `showCopyButton`.
- It registers only javascript, typescript, python, csharp and json (`:10-26`). Anything else renders as plain `<code>` (`:102-110`).
- It becomes `role="region"` with `tabIndex=0` **only while overflowing** (`:119-121`, `use-scroll-overflow.util.ts`).
- It hard-codes a ui-monospace font stack in `sx` (`:122-134`), not Space Mono.

### Precedents the mapping should match

- **Heading levels.** `DetailCard.headingLevel?: 2|3|4|5|6` (`DetailCard.tsx:43,61,145-148`) and `EmptyState.headingLevel?: 2|3|4` (`EmptyState.tsx:27,42,80-81`) set the level through `component` and keep the visual `variant` separate.
- **Scroll regions.** `PinTile.component.tsx:71-75` is always a region, named `` `${title} content` ``.
- **New-tab links.** `LoginForm.component.tsx:129,139` and `MapAttribution.component.tsx:56` use `target="_blank" rel="noopener noreferrer"` with **no** announcement. Core already exports `VisuallyHidden` (`src/ui/index.ts:8-9`).

### Tests and guards

- **Web** maps `react-markdown` to a stub that renders the raw source (`apps/web/jest.config.js:65-68`, `__tests__/__mocks__/reactMarkdownMock.tsx:3-8`). `PortalMessage.test.tsx:74-79` and `PortalSession.test.tsx:141-145` mock it inline, and `PinnedResultContent.test.tsx:42-44` relies on the stub's output. Real markdown output can't be asserted in web tests.
- **Core** has no mapper (`packages/core/jest.config.js:32-38`). `ContentBlockRenderer.test.tsx:6-12` mocks it inline.
- **Axe.** `component-axe.guard` in core and web requires `expectNoAxeViolations` in a new component's own test.
- **No guard enforces "no `sx`".** The rule lives only in `CLAUDE.md`.
- **Browser egress.** `subprocessor-browser-egress.guard.test.ts:30` greps shipped source for host literals. Runtime `<img src>` is invisible to it, so the image-as-link rule is what keeps egress at zero.
- **One `h1`.** `route-announcer.util.ts:65-73` reads the first `h1`. Several tests assert exactly one `h1` (`DataResult.test.tsx:306,315`, `PinnedResultDetail.container.test.tsx:67`, …), but none renders real markdown.

## The design space

### Decision 1 — The shape of the core API

- **A. A `Markdown` component.** `<Markdown source density headingBase />` wraps `ReactMarkdown` + `remark-gfm` + the element map, and owns the per-instance concerns (footnote id prefix, `data-markdown` root).
- **B. Export only a `markdownComponents(opts)` map.** Each caller assembles `ReactMarkdown` itself.
- **C. Both.** A owns the plugins and wrapper, and the map is exported for tests and for web's override.

| | A | B | C |
|---|---|---|---|
| Callers can drift (forget GFM, forget the id prefix) | no | yes | no |
| Glossary and portal share one path | yes | yes | yes |
| Web override seam | needs one (Decision 2) | natural | via the seam |

**Lean: A**, with the map an internal detail. Every caller needs the same plugins, root marker and footnote prefix, and B hands each of them a way to get one wrong.

### Decision 2 — How web injects syntax highlighting

Core can't import `HighlightedCode`.

- **A. Re-register `"text"` in web** with its own `Markdown` wrapper. That covers the portal and pins, but not the glossary, which doesn't go through blocks.
- **B. A React context** (`MarkdownOverridesProvider`) mounted in web's `Application.provider`. It reaches every `Markdown` under it, but core's pure UI then reads context.
- **C. A module-level registration**, `registerMarkdownCodeRenderer(fn)`, mirroring `registerBlockRenderer`. Web calls it in `main.tsx` beside its other registrations, and core falls back to its own themed `pre` when nothing is registered.

| | A | B | C |
|---|---|---|---|
| Covers glossary + portal + pins | no | yes | yes |
| Matches an existing seam | yes | no (new pattern) | yes (`registerBlockRenderer`) |
| Storybook / tests | re-register per test | provider per story | call once in setup, or render the fallback |

**Lean: C.** It is the seam web already uses for blocks, it covers every `Markdown` without a provider, and the fallback keeps core usable on its own.

### Decision 3 — Where the styling lives

- **A. MUI components with variants only.** `Typography variant`, `Table size="small"`, `Link`, `Divider`. Anything palette-derived (blockquote rule, inline-code background) goes in `a11yComponents()` as `MuiCssBaseline` rules scoped to `[data-markdown]`, like `codeBlockRules`. Density is a `data-density` attribute on the root that those rules read.
- **B. A styled wrapper** (`styled(Box)`) inside the component with the rules inline. That is styling outside the theme, the thing the issue removes from the glossary.

**Lean: A.** Literal values (margins, the compact paragraph's size) go in both JSONs under a `MuiCssBaseline` `[data-markdown]` block. Palette-derived rules go in `markdownRules(palette)` beside `codeBlockRules`. Elements use the theme's existing variants: headings by level, body1 (compact: body2), and the `code` variant.

### Decision 4 — Which element gets which treatment

These per-element calls come straight from the PRD; the survey adds the following specifics.

- **Headings.** The level is `min(6, depth + headingBase - 1)`, where `headingBase` defaults to 2: `#` → h2, `#####` / `######` → h6. The visual variant follows the rendered level (`h2` variant for h2), matching `DetailCard`'s split between level and variant.
- **Links.**
  - An absolute `http(s)` URL to another origin gets `target="_blank" rel="noopener noreferrer"`, plus a `VisuallyHidden` " (opens in a new tab)".
  - A relative or same-origin URL stays in the same tab.
  - ReactMarkdown's default `urlTransform` already neutralises `javascript:` and other unsafe protocols. Keep it.
- **Images.** Rendered as a `Link` to the URL with text `Image: {alt}`, or the URL when `alt` is empty, as an external link. Nothing loads.
- **Tables.** `TableContainer` as a focusable named region (`role="region"`, `tabIndex=0`) wrapping MUI `Table size="small"`, with `th` from `TableHead` and the GFM `align` passed as the cell's `align`.
- **Code.**
  - Fenced code goes through the registered renderer (web: `HighlightedCode` with `label="Code"` and the fence language). The fallback is a `pre[data-code-block]` with the same overflow region behaviour.
  - Inline code is `Typography component="code"` in the theme's `code` variant, with a palette background at AA.
- **Task lists.** `input type=checkbox disabled checked` stays a native disabled checkbox, so its state is announced and it isn't a control. GFM already emits it this way; the mapping keeps it and styles it.
- **Footnotes.** Passed through with a **per-instance id prefix** (`remarkRehypeOptions.clobberPrefix`, a `useId` value). Today two answers on one page would both emit `user-content-fn-1` and their back-references would jump to the wrong message.
- **Raw HTML.** Still not rendered (no `rehype-raw`).
- **Unmapped elements.** They fall back to ReactMarkdown's default element, so nothing throws.

**Lean: as listed.** Of these, the footnote prefix is the one call the PRD doesn't make, and without it footnotes are broken.

### Decision 5 — Testing real markdown

- **A. Per-element tests in core against real `react-markdown`.** Core's ESM Jest runs `unstable_mockModule` already, so the ESM-only package should load once it isn't mocked. Web keeps its stub, and its tests assert wiring (the registration, the glossary using `Markdown`), not rendered markup.
- **B. Remove web's stub.** It is ESM-only, and the stub exists because web's Jest couldn't load it (`jest.config.js:65-68`), so this is a bigger infrastructure change.

**Lean: A.** Verify in plan slice 1 that core's Jest loads `react-markdown` + `remark-gfm` unmocked. If it doesn't, add a `transformIgnorePatterns` exception in core only.

## Tradeoff comparison

|  | D1 component | D2 registration | D3 theme rules | D4 per-element | D5 core tests |
|---|---|---|---|---|---|
| Packages | core | core + web | core | core (+ web code) | core |
| New pattern | `Markdown` | mirrors existing | mirrors `codeBlockRules` | — | — |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. Add `Markdown` to `@portalai/core/ui`:
   - **Props:** `{ source: string; density?: "default" | "compact"; headingBase?: 2|3|4|5|6 }`.
   - **Rendering:** `ReactMarkdown` + `remark-gfm` with a themed element map, inside a `data-markdown` root that carries `data-density`, with a per-instance footnote prefix.
2. Add `registerMarkdownCodeRenderer(renderer)` to core. Web registers a `HighlightedCode` adapter in `main.tsx`. Unregistered, core renders a themed `pre[data-code-block]`.
3. Put the styling in the theme:
   - literal values in both JSONs under a `MuiCssBaseline` `[data-markdown]` block;
   - palette-derived rules (blockquote rule and text, inline-code background, table borders) in `markdownRules(palette)` in `a11yComponents()`;
   - any new token in `theme-contrast.test.ts`.
4. Elements follow Decision 4:
   - headings demoted from `headingBase`;
   - external links in a new tab with a hidden announcement;
   - images as links;
   - tables and code in focusable scroll regions;
   - task lists as disabled native checkboxes;
   - footnotes with a per-instance prefix;
   - raw HTML off.
5. `renderText` renders `<Markdown source=… />`. Portal (persisted and streaming) and pins inherit it.
6. `GlossaryList` replaces `GlossaryProse` and its `sx` with `<Markdown density="compact" />`.
7. Register `sql`, `bash` and `yaml` in `HighlightedCode`, the fence languages agents emit most beyond the current five.
8. Docs:
   - the ACR's 1.3.1 and 2.4.4 rows, plus a note that new-window links are announced (3.2.5 is AAA, so there is no row to add);
   - a `CLAUDE.md` line making `Markdown` the way to render markdown.

## Open questions

1. **How should a table's scroll region be named?** Several tables in one answer would all be "Table". **Lean: "Table: <first header cell>"**, falling back to "Table". It is short, distinct in practice, and mirrors `PinTile`'s content naming.
2. **Should glossary definitions gain GFM?** They render without it today, and the content has no tables or task lists. **Lean: yes, through the same component.** One path, and the compact density keeps them one `body2` paragraph.
3. **Should inline code use Space Mono, when `HighlightedCode` hard-codes a ui-monospace stack?** **Lean: theme `code` variant (Space Mono) for both.** Move `HighlightedCode`'s font to the theme `[data-code-block]` rule in the same PR, so all code reads the same.
4. **Should the copy button on fenced code in answers be shown?** **Lean: yes (`showCopyButton` default).** Copying a query or snippet from an answer is the common action.
5. **Does the pinned tile view need `headingBase` 3, since tiles sit under the dashboard's section `h2`?** **Lean: yes.** `FavoritePinTile` (`apps/web/src/components/FavoritePinTile.component.tsx:46`) renders `PinnedResultContent` as the tile's child. It passes `headingBase={3}` through to the text block (a render option on `ContentBlockRenderer`, which the spec pins), so headings nest under the section heading.

## Enterprise-scale considerations

- **Concurrency & correctness.** N/A because this is client rendering only, with no shared state. The registration is set once at bootstrap.
- **Accuracy & auditability.** N/A because nothing is stored or billed. Persisted blocks are unchanged; only their rendering is.
- **Failure modes.** Lean: fail safe. Malformed or partial markdown (an unclosed fence mid-stream) still renders through ReactMarkdown's tolerant parser, an unknown element falls back to the default tag, and an unregistered code renderer falls back to themed `pre`. Unsafe URLs stay neutralised by the default `urlTransform`, and raw HTML stays off.
- **Scale & unbounded growth.** Lean: the element map is built once (module scope, or `useMemo` keyed by density), so long sessions with many blocks don't rebuild it per render. A very long answer is unaffected beyond today's cost.
- **Multi-tenancy.** N/A because rendering is per viewer. Images stay links, so agent-written markdown can't make a viewer's browser fetch a third-party URL (no tracking pixels, no new egress for the subprocessor list).
- **Contract stability.** Lean: `Markdown`'s props are the contract. `density` and `headingBase` cover the known callers (portal, pin tile, glossary), and the code registration leaves room for more overrides later without changing call sites.
- **Data lifecycle.** N/A because nothing is retained.

## What this doesn't decide

- **The marketing site.** It renders no markdown. Its JSON-LD carries markdown syntax (`**inactive**`) verbatim, which is a separate site fix.
- **FAQ, Troubleshooting and the `help` block.** They're plain text by design, and changing them is a content decision.
- **Rendering raw HTML, math, Mermaid, inline images or an image proxy.** Out of scope per the PRD (XSS surface, or new egress).
- **Removing web's react-markdown stub.** It's test infrastructure, not needed for this.
- **The agent's markdown style (system prompt).**

## Next step

`docs/THEMED_PORTAL_MARKDOWN.spec.md` pins `Markdown`'s props, the code-renderer registration type, the theme rules and tokens, and the per-element contract. `.plan.md` slices it roughly as:

1. Core `Markdown` with headings, paragraphs and inline elements, and its tests (proving real `react-markdown` loads in core's Jest).
2. Links, images, lists and task lists, blockquotes.
3. Tables and code as scroll regions, plus the code registration and fallback.
4. Footnotes with a per-instance prefix.
5. `renderText` and the pin `headingBase`.
6. Web's `HighlightedCode` registration and new languages.
7. Glossary migration.
8. Docs (ACR, `CLAUDE.md`).
