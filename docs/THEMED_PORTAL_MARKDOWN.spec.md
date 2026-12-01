# Themed portal markdown — Spec

Pins the core `Markdown` component, its element mapping, the code-renderer seam web uses for syntax highlighting, the theme rules, and the tests for each. Builds on [the discovery](THEMED_PORTAL_MARKDOWN.discovery.md) for [#1138](https://github.com/EnterpriseBT/portal-ai/issues/1138).

## As built (implementation notes)

- **Region names are distinct (slice 5).** The full-element axe run flagged duplicate landmark names (`landmark-unique`) for several unlabelled code blocks, all "Code".
  - A code region is now "Code (<language>): <first line, 40 chars>", or "Code: <first line>" with no language. That is also the `label` handed to a registered renderer.
  - A table is "Table: <up to three headers>".
- **Task items are labels (slice 5).** axe flagged the GFM task checkboxes as unlabelled form fields, so a task item's content is wrapped in a `<label>`, and each checkbox is named by its item.
- **Core lint allows `tabIndex` on `role="region"` (slice 3)**, as web's does.
- **Storybook and coverage (after slice 3).** There is a `Components/Markdown` story per element, plus a test that fails if `Markdown` emits an element neither the map nor the theme accounts for.

## Key decisions (flag for review)

1. **One `Markdown` component in core** (discovery D1). Every caller gets the same plugins, root marker and footnote prefix. The element map is internal.
2. **Highlighting is injected with `registerMarkdownCodeRenderer`** (D2), mirroring `registerBlockRenderer`. Web registers a `HighlightedCode` adapter in `main.tsx`. Without one, core renders a themed `pre`.
3. **Styling lives in the theme** (D3).
   - Literal values go in both JSONs under `MuiCssBaseline` `[data-markdown]`.
   - Palette-derived rules go in `markdownRules(palette)` inside `a11yComponents()`.
   - **No new palette tokens.** Inline code reuses `code.background` / `code.text`, already held at AA. Blockquote text uses `text.secondary`. Rules and table borders use `divider`.
4. **Footnotes get a per-instance id prefix** (D4). Without it, two answers on one page share `user-content-fn-1` and their back-references cross.
5. **Real `react-markdown` runs in core's tests** (D5). Web keeps its stub, so web tests assert wiring only.
6. **The discovery's open questions take its suggested answers:**
   - A table's scroll region is named "Table: <first header>".
   - The glossary goes through the same component, GFM included, in `compact` density.
   - All code uses the theme's Space Mono. `HighlightedCode`'s hard-coded font stack moves to the theme.
   - Fenced code in answers keeps its copy button.
   - Pin tiles pass `headingBase={3}`.
7. **Lists stay native `ul` / `ol` / `li`, styled by the theme.** The PRD says `List*`, but MUI `List` is for navigation lists and would change list semantics.
8. **A new guard** fails CI on any `react-markdown` import in `apps/web/src` outside test mocks, making `Markdown` the convention.

## Scope

### In scope
- **Core:**
  - the `Markdown` component and its helpers;
  - `registerMarkdownCodeRenderer`;
  - a `headingBase` render option on `ContentBlockRenderer`;
  - theme rules in both JSONs and `a11yComponents()`.
- **Web:**
  - the `HighlightedCode` registration, with `sql`, `bash` and `yaml` added;
  - the glossary migration;
  - the pin tile's `headingBase`;
  - the guard.
- **Docs:** the ACR rows for 1.3.1 and 2.4.4, and a line in `CLAUDE.md`.

### Out of scope
- The marketing site (renders no markdown).
- FAQ, Troubleshooting and the `help` block (plain text by design).
- Raw HTML, math, Mermaid, inline images or an image proxy.
- Web's react-markdown test stub.
- The agent's prompt.

## Surface

### Core: `packages/core/src/ui/Markdown.tsx` (new; exported from `src/ui/index.ts`)

```ts
export type MarkdownHeadingBase = 2 | 3 | 4 | 5 | 6;

export interface MarkdownProps {
  /** The markdown source. Partial or malformed input renders without throwing. */
  source: string;
  /** "compact": body2 paragraphs and tight spacing (the Help glossary). */
  density?: "default" | "compact";
  /** The rendered level of a markdown `#` heading (default 2: the page keeps its h1). */
  headingBase?: MarkdownHeadingBase;
  /** "example": the glossary's italic example line. */
  tone?: "default" | "example";
}

export const Markdown: React.FC<MarkdownProps>;

/** Rendered level for a markdown heading of `depth` (1–6): min(6, depth + base - 1). */
export function markdownHeadingLevel(depth: number, base?: MarkdownHeadingBase): 2|3|4|5|6;

/** True for an absolute http(s) URL whose origin isn't `origin` (default window.location.origin). */
export function isExternalHref(href: string, origin?: string): boolean;

export interface MarkdownCodeProps {
  code: string;            // the fence's text, trailing newline trimmed
  language: string | null; // the fence's info string, lowercased, else null
  label: string;           // "Code" or "Code: <language>": names its scroll region
}
export type MarkdownCodeRenderer = (props: MarkdownCodeProps) => React.ReactNode;
/** Register (or clear with null) the renderer for fenced and indented code blocks. */
export function registerMarkdownCodeRenderer(renderer: MarkdownCodeRenderer | null): void;
```

#### Rendering

- **The parser call.** `ReactMarkdown` with:
  - `remarkPlugins={[remarkGfm]}`;
  - the default `urlTransform`, which neutralises `javascript:` and similar;
  - **no** `rehype-raw`;
  - `remarkRehypeOptions={{ clobberPrefix: `${id}-`, footnoteLabelTagName: "p", footnoteLabelProperties: { className: ["sr-only"] } }}`. Here `id` is `useId()` with non-alphanumerics removed, so every instance's footnote ids are unique.
- **The root** is a `Box` with `data-markdown`, `data-density={density}` and `data-tone={tone}`. No `sx`.
- **The element map** is built once per `(headingBase)` (`useMemo`).

| Markdown | Renders | Contract |
|---|---|---|
| `#`…`######` | `Typography variant="h{L}" component="h{L}"`, L = `markdownHeadingLevel(depth, headingBase)` | never an `h1` |
| paragraph | `Typography variant="body1"` (compact: `"body2"`) `component="p"` | |
| hard break, `em`, `strong`, `del` | native elements | |
| link | MUI `Link href` | external (`isExternalHref`): `target="_blank" rel="noopener noreferrer"` plus `<VisuallyHidden> (opens in a new tab)</VisuallyHidden>`; otherwise same tab (footnote `#…` refs included) |
| autolink (GFM) | as link | |
| image | MUI `Link` to `src`, external, text `Image: {alt}` (or `src` when `alt` is empty); with no `src` (removed by `urlTransform`), plain `alt` text | **no `<img>` element is ever rendered** |
| `ul` / `ol` (`start` kept) / `li`, nested | native elements | GFM task item: its native `<input type="checkbox" disabled>` keeps its `checked` state |
| blockquote | native `blockquote` | |
| inline code | `Typography component="code" variant="monospace"` | |
| fenced or indented code | the registered `MarkdownCodeRenderer`, else `<pre data-code-block role="region" tabIndex={0} aria-label={label}><code>…</code></pre>` | |
| table (GFM) | `TableContainer role="region" tabIndex={0} aria-label="Table: {first header cell text}"` (or "Table") → `Table size="small"` → `TableHead` / `TableBody` / `TableRow` / `TableCell` | `th` is `TableCell component="th" scope="col"`; GFM `align` → `align` |
| `hr` | `Divider` | |
| footnotes (GFM) | default elements with the prefixed ids | refs link to `#{id}-fn-N` and back-refs to `#{id}-fnref-N` |
| raw HTML | not rendered | |
| anything else | ReactMarkdown's default element | never throws |

### Core: `ContentBlockRenderer.tsx`

- `BlockRenderContext` gains `headingBase?: MarkdownHeadingBase`.
- `ContentBlockRendererProps` gains `headingBase?: MarkdownHeadingBase`, which is threaded into `ctx`.
- `renderText` becomes `(block, ctx) => <Markdown source={String(block.content ?? "")} headingBase={ctx?.headingBase} />`.

### Core: theme

**`a11yComponents()`** (`packages/core/src/ui/ThemeProvider.tsx:325`) spreads `markdownRules(palette)` into `MuiCssBaseline`:

```ts
export function markdownRules(palette: Palette): Record<string, Record<string, unknown>>;
// "[data-markdown] blockquote": { borderLeft: `3px solid ${palette.divider}`, color: palette.text.secondary }
// "[data-markdown] code:not(pre code)": { backgroundColor: palette.code.background, color: palette.code.text }
// "[data-markdown] .MuiTableCell-root": { borderColor: palette.divider }
// "[data-markdown] hr": { borderColor: palette.divider }
```

**Both JSONs, `MuiCssBaseline` styleOverrides.** These are literal values only; light and dark are identical.
- `[data-markdown] > * + *`: `marginTop: "0.75em"`.
- `[data-markdown] ul, [data-markdown] ol`: `paddingLeft: "1.5em"`, `margin: 0`.
- `[data-markdown] li.task-list-item`: `listStyle: "none"`.
- `[data-markdown] blockquote`: `margin: 0`, `paddingLeft: "1em"`.
- `[data-markdown] code:not(pre code)`: `borderRadius: 4`, `padding: "0.1em 0.35em"`, `fontSize: "0.85em"`.
- `[data-markdown] .sr-only`: the visually-hidden box (clip, 1px, absolute).
- `[data-markdown][data-density="compact"] > * + *`: `marginTop: "0.5em"`.
- `[data-markdown][data-tone="example"]`: `fontStyle: "italic"`.
- `[data-code-block][data-code-block]`: `fontFamily: "'Space Mono', 'Courier New', monospace"`. This replaces `HighlightedCode`'s `sx` font stack.

### Web

- **Highlighting adapter.** New file `apps/web/src/utils/markdown-code-renderer.util.tsx`:
  - `registerMarkdownCodeHighlighting()` calls `registerMarkdownCodeRenderer(({ code, language, label }) => <HighlightedCode code={code} label={label} language={toHighlightLanguage(language)} />)`.
  - `toHighlightLanguage(lang: string | null): HighlightLanguage | undefined` maps `js`, `ts`, `py`, `cs`/`c#`, `sh`/`shell`/`zsh` and `yml` to their full names, passes known names through, and returns `undefined` for anything else (which renders as plain themed code).
  - `main.tsx` calls it beside the other registrations.
- **`HighlightedCode.component.tsx`:**
  - registers `sql`, `bash` and `yaml` (from `highlight.js/lib/languages/*`);
  - `HighlightLanguage` gains `"sql" | "bash" | "yaml"`;
  - its `sx` `fontFamily` is removed, since the theme now owns it.
- **`GlossaryList.component.tsx`:** `GlossaryProse` and its `sx` are removed. A definition renders `<Markdown source={…} density="compact" />`, and an example renders the same with `tone="example"`.
- **Pins.**
  - `PinnedResultContentUI` gains `headingBase?: MarkdownHeadingBase`, passed to `ContentBlockRenderer`.
  - `PinnedResultContent` threads it.
  - `FavoritePinTile.component.tsx:46` passes `headingBase={3}`.
- **New guard** `apps/web/src/__tests__/markdown-renderer.guard.test.ts`: fails on any import of `react-markdown` in `apps/web/src` outside `__tests__/__mocks__/`.

### Docs

- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`:
  - 1.3.1: portal answers' headings start at `h2`.
  - 2.4.4: markdown links, and images rendered as links named "Image: …".
  - The evaluated-build note: new-window links are announced. 3.2.5 is AAA, so the report has no row for it.
  - The report date.
- `CLAUDE.md`, Accessibility Requirements: "Markdown renders only through core's `Markdown` (themed, headings from `h2`, images as links); `markdown-renderer.guard.test.ts` enforces it."

## Migration
## Seed

None. No schema or data change.

## TDD test plan

Run each package's tests with `npm run test:unit -- --testPathPattern <file>` (core: `cd packages/core`; web: `cd apps/web`).

### Core: `packages/core/src/__tests__/ui/Markdown.test.tsx` (new, real `react-markdown` + `remark-gfm`)

- **Headings:** `#`…`######` render h2, h3, h4, h5, h6, h6. `headingBase={3}`: `#` is h3. No `h1` in any fixture. (3)
- **Text:** paragraphs (`body1`; compact: `body2`), a hard break (`br`), and `em` / `strong` / `del`. (3)
- **Links:**
  - external: `target` and `rel` set, accessible name ends "(opens in a new tab)";
  - relative and same-origin: no `target`;
  - `javascript:alert(1)` leaves no `javascript:` href;
  - a bare GFM URL becomes a link. (4)
- **Images:**
  - `![chart](https://x.test/a.png)` renders no `img` and a link named "Image: chart" to the URL;
  - empty alt: the link text is the URL;
  - a `javascript:` src: plain alt text, no link. (3)
- **Lists:**
  - `ol start=3`;
  - nested `ul` inside `ol`;
  - task list: two disabled checkboxes, one `checked`, and clicking doesn't change it. (3)
- **Blockquote and inline code:** native `blockquote`; `code` with the monospace variant. (2)
- **Code:**
  - fallback: `pre[data-code-block]` is a region named "Code: sql" with `tabIndex=0`;
  - a registered renderer receives `{ code, language: "sql", label: "Code: sql" }`;
  - an unlabelled fence gets `language: null` and "Code";
  - `register…(null)` restores the fallback. (4)
- **Tables:** a region named "Table: Name" with `tabIndex=0`; `th` with `scope=col`; a right-aligned column's cells `align="right"`; a ragged table renders. (4)
- **`hr`:** renders a Divider (`hr`, MUI class). (1)
- **Footnotes:** the ref links to its note and the back-ref returns; two `Markdown` instances on one page produce no duplicate ids. (2)
- **Safety and robustness:** raw `<script>` / `<b>` shows as text with no element; an unclosed fence renders without throwing; empty source renders an empty root. (3)
- **Root attributes:** `data-density` and `data-tone` are set. (1)
- **Axe:** a full-element fixture has no violations under `brand` and under `brand.dark`. This satisfies `component-axe.guard`. (2)

### Core: `packages/core/src/__tests__/ui/markdown-helpers.test.ts` (new)

- `markdownHeadingLevel` over depths 1–6 for bases 2 and 3, capped at 6. (2)
- `isExternalHref`: another origin is true; the same origin, a relative URL, `#fn`, and `mailto:` are false. (2)

### Core: `ContentBlockRenderer.test.tsx` (edit)

- A text block renders through `Markdown` (its root has `data-markdown`). `headingBase` reaches it. (2)

### Core: `packages/core/src/__tests__/ui/theme-markdown.test.ts` (new)

- In both themes: the `MuiCssBaseline` `[data-markdown]` keys exist, and `markdownRules` uses `divider`, `text.secondary` and `code.*`. (2)
- `[data-code-block]` uses Space Mono. (1)
- `theme-contrast.test.ts` is unchanged, because no token is added.

### Web (the stub stays)

- `__tests__/markdown-code-renderer.util.test.tsx` (new):
  - `toHighlightLanguage` aliases and the unknown case;
  - registering renders `HighlightedCode` with the label;
  - axe on the rendered block. (4)
- `__tests__/HighlightedCode.test.tsx` (edit): `sql`, `bash` and `yaml` get `hljs-*` spans. (3)
- `__tests__/GlossaryList.test.tsx` (edit): definitions render inside `[data-markdown][data-density=compact]`; examples have `data-tone=example`. (2)
- `__tests__/PinnedResultContent.test.tsx` / `FavoritePinTile` test (edit): `headingBase` 3 reaches `ContentBlockRenderer`. (2)
- `__tests__/markdown-renderer.guard.test.ts` (new): no `react-markdown` import outside mocks. (1)

**Totals ≈ 56 cases** (core 44, web 12).

## Acceptance criteria

- [ ] An answer using every element renders in the theme's fonts and palette, and follows a Brand ↔ Brand Dark switch without a reload.
- [ ] A portal page has exactly one `h1`; a markdown `#` in an answer is an `h2` (an `h3` in a dashboard pin tile).
- [ ] `theme-contrast.test.ts` stays green, with no new tokens.
- [ ] A markdown image never loads its URL; it is a link named "Image: …".
- [ ] External links open in a new tab and announce it; internal links don't.
- [ ] Wide tables and long code lines scroll inside a focusable named region, and the page never scrolls horizontally (phone width included).
- [ ] Fenced `sql` / `bash` / `yaml` / `ts` / `py` code is highlighted in the app's code colours; an unknown language renders as plain themed code.
- [ ] Task-list checkboxes show state and can't be toggled.
- [ ] A pinned text result matches its message.
- [ ] Glossary definitions read as today (compact, `body2`), and `GlossaryList` has no markdown `sx`.
- [ ] Footnotes link both ways and never collide across messages.
- [ ] Malformed or streaming partial markdown renders without throwing.
- [ ] Axe is clean on the full fixture in both themes; lint, the axe guards and the new markdown guard pass.

## Risks & rollback

- **Core's Jest may not load ESM-only `react-markdown` unmocked.** Plan slice 1 proves it first. If it fails, add a core-only `transformIgnorePatterns` exception, as web avoided doing.
- **Theme `MuiCssBaseline` rules are global by selector.** Every rule is scoped to `[data-markdown]` or `[data-code-block]`, so no other surface changes. Moving `HighlightedCode`'s font into the theme changes its existing callers' font from ui-monospace to Space Mono. This is intended (one code font) and worth a visual check in smoke.
- **Glossary output.** The glossary gains GFM, so a stray `|` or `~~` in glossary copy could start rendering as a table or strikethrough. The smoke step reads every entry.
- **Rollback:** revert the branch. There's no data or contract change.

## Files touched

- **core:**
  - new `src/ui/Markdown.tsx`;
  - edit `src/ui/ContentBlockRenderer.tsx`, `src/ui/ThemeProvider.tsx` (`markdownRules`), `src/ui/index.ts`;
  - edit `src/assets/themes/brand-theme.json` and `brand-theme-dark.json`;
  - tests: new `Markdown.test.tsx`, `markdown-helpers.test.ts`, `theme-markdown.test.ts`; edit `ContentBlockRenderer.test.tsx`.
- **web:**
  - new `utils/markdown-code-renderer.util.tsx`;
  - edit `main.tsx`, `components/HighlightedCode.component.tsx`, `components/GlossaryList.component.tsx`, `components/PinnedResultContent.component.tsx`, `components/FavoritePinTile.component.tsx`;
  - tests: new `markdown-code-renderer.util.test.tsx`, `markdown-renderer.guard.test.ts`; edits as listed;
  - stories: edit `stories/GlossaryList.component.stories.tsx` if its fixtures change; add a core story, `packages/core/src/stories/Markdown.stories.tsx`, with the full fixture in both themes.
- **docs:** `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, `CLAUDE.md`.

## Next step

`docs/THEMED_PORTAL_MARKDOWN.plan.md` slices this into about 7 TDD commits:

1. `Markdown` core with headings and text, proving real `react-markdown` loads in core's Jest.
2. Links, images, lists, task lists, blockquotes and inline code.
3. Tables and code regions, plus `registerMarkdownCodeRenderer`.
4. Footnotes and robustness.
5. The theme rules and `renderText` with `headingBase`.
6. The web adapter, new languages and the pin tile.
7. Glossary migration, the guard and docs.
