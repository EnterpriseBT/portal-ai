# Code fields: format and highlight, IDE-style — Discovery

**Issue:** [EnterpriseBT/portal-ai#1220](https://github.com/EnterpriseBT/portal-ai/issues/1220)

**Why this exists.** Since #1164, two code fields render highlighted like an editor: the API connector's GraphQL **Query** and **Variables**, through `CodeInputUI`. The other places a user writes code are still plain textareas with inline monospace: the POST body template, the JSONata transform, the curated-view SQL filter, and record JSON values. None of them can be formatted, so a pasted one-line query or minified JSON has to be re-indented by hand. Separately, #1131 left a note: every page carries highlight.js in its first load, because `main.tsx` registers the Markdown code renderer eagerly.

This is the work that gives every code field **one shared editor** that highlights and formats, and that makes highlight.js load only with the first piece of code that needs it.

## The current shape

### The editor pieces

| Piece | Location | Note |
|---|---|---|
| `CodeInputUI` | `apps/web/src/components/CodeInput.component.tsx:32-53` | A `forwardRef` textarea used as `TextField`'s `inputComponent`. A highlighted `pre[data-code-block] aria-hidden` sizes the box, and the transparent textarea sits on top. Label, helper text, `aria-invalid` and `aria-describedby` all come from `TextField`. |
| Highlighter | `apps/web/src/utils/code-highlight.util.ts:8-30` | highlight.js core plus the `json` and `graphql` grammars, imported at module level. `CodeInputLanguage = "json" \| "graphql"`. Falls back to escaped text when highlighting fails. |
| Theme | `packages/core/src/ui/ThemeProvider.tsx:89-126` (`codeBlockRules`), `:136-160` (`codeInputRules`); `brand-theme*.json:429-470` | `.hljs-*` token colours from `palette.code`. Shared font, size and line height so the caret lines up with the text. |
| Caret insert | `workflows/RestApiConnector/utils/use-caret-insert.util.ts:17-30` | The chips set the value through `onChange` plus `setSelectionRange`, so **browser undo does not cover an insert**. A Format built the same way would have the same problem. |

What `CodeInputUI` doesn't do today:
- no key handling (Tab leaves the field, so there's no trap, but there's also no indent);
- no Format action;
- no size limit on highlighting, which re-runs synchronously on every keystroke;
- no line numbers, bracket matching or folding.

### The code fields

| Field | Location | Language | Today |
|---|---|---|---|
| GraphQL Query | `workflows/RestApiConnector/GraphqlRequestFields.component.tsx:70-100` | GraphQL | `CodeInputUI`, with chips to the right |
| GraphQL Variables | same, `:107-134` | JSON (placeholders quoted) | `CodeInputUI`, with chips |
| POST body template | `workflows/RestApiConnector/BodyTemplateField.component.tsx:51-72` | JSON; `{{pageNumber}}` may be **unquoted** | plain `TextField`, not monospace; no story |
| Transform | `workflows/RestApiConnector/TransformEditor.component.tsx:66-84` | JSONata | inline `style` monospace (`:80`); no story |
| SQL filter | `components/FilterSqlEditor.component.tsx:95-117` | SQL (Postgres) | inline `style` monospace (`:110`); read-only once the plan lapses (`:104-110`) |
| Record json / geometry | `components/DynamicRecordField.component.tsx:234-262` | JSON / GeoJSON | `sx` monospace; validated on blur (`:52-84`); reformat-on-blur removed in #757 (`:75-78`); no story |

Places that are not editable code:
- `RegisterToolpackDialog`: the signing secret and the `KEY: value` auth headers;
- `ToolpackMetadataModal`;
- the read-only record cells.

The inline `style` and `sx` monospace on three of the fields already break the theme rule (`apps/web/CLAUDE.md`). Moving them onto the shared editor fixes that.

### Read-only highlighting and the first load

- `components/HighlightedCode.component.tsx:10-33` registers 8 grammars at module scope: javascript, typescript, python, csharp, json, sql, bash and yaml. It shares hljs core with `code-highlight.util`.
- Its importers are `PreviewPane`, `JobDetail.view`, `ConnectorInstance.view`, `RegisterToolpackDialog`, `ToolpackMetadataModal` and `utils/markdown-code-renderer.util.tsx:7,60`.
- `main.tsx:17,29` calls `registerMarkdownCodeHighlighting()` eagerly. That one import puts hljs in the entry chunk.
- Core has a ready-made fallback. With no renderer registered, `packages/core/src/ui/MarkdownCodeBlock.tsx:20-60` renders `pre[data-code-block][data-markdown-code]` as plain themed text. It keeps the same region role, `tabIndex` and label.
- Lazy-loading precedent:
  - `MapWidgetGate` and `D3WidgetGate`: `React.lazy` with a placeholder that holds the height;
  - `AdvancedFilterBuilderLazy`;
  - `__tests__/bootstrap-imports.guard.test.ts`, which already polices what `main.tsx` may import (#1131).

### Bundle and dependencies

- `scripts/check-web-bundle.mjs:44-77` measures the initial load (brotli) against `apps/web/bundle-budget.json`, which is 351,473 B. It fails when a `SIGNATURES` library appears in the initial load (maplibre, d3, auth0, oidc). highlight.js is **not** one of the signatures yet.
- Routes auto-code-split. Every code field already lives in a route chunk:
  - `connectors.index` for the API connector workflow;
  - `views.*` for curated views;
  - `entities._entityId*` for the record dialogs.
- Installed: `highlight.js` 11.11.1 and `jsonata` ^2.2.1 in web. `prettier` ~3.8.1 is a devDependency only.
- Not installed: `graphql`, `sql-formatter`, any `@codemirror/*`, `monaco-editor`.
- `jsonata` exposes only `ast()` (`jsonata.d.ts:68`). It has **no printer**.

### Guards that constrain the design

- `component-axe.guard.test.ts`: every component test calls `expectNoAxeViolations`.
- `theme-contrast.test.ts:307-320,386`: every `palette.code` token must reach AA in both themes, and both themes must define the same tokens.
- ACR 2.1.2 No Keyboard Trap (`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md:59`) reads "Supports". No test yet asserts that Tab leaves a code field.

## The design space

### Decision 1 — Extend `CodeInputUI`, or adopt CodeMirror 6

**A. Extend `CodeInputUI`.** Wrap it in a `CodeFieldUI`: a `TextField` with `CodeInputUI`, plus a footer holding a **Format** button and a status line. Format and the caret inserts replace text through one `replaceText` util built on `document.execCommand("insertText")`, so the browser's undo covers them. Where `execCommand` isn't available (jsdom), it falls back to setting the value.

**B. CodeMirror 6.** A contenteditable editor with its own undo history, plus line numbers, bracket matching and folding. It can't be `TextField`'s `inputComponent`, so the label, `aria-describedby` and `aria-invalid` would have to be rewired by hand onto `.cm-content`. Its highlighting comes from its own `HighlightStyle`, mapped onto `palette.code`. Tab needs `indentWithTab` left off. Roughly 60–100 KB brotli lands in the route chunks, which is outside the initial-load budget but still paid by every screen that renders a code field.

| | A (extend) | B (CodeMirror 6) |
|---|---|---|
| a11y contract | unchanged: `TextField` owns it | re-plumbed per field; a new 2.1.2 risk |
| Undo | native, through `insertText` (Chrome, Firefox, Safari) | built in |
| Line numbers / folding / brackets | no | yes |
| Route-chunk weight | small (hljs, already loaded) | +60–100 KB |
| Theme | existing `.hljs-*` rules | second token mapping in both themes |
| Test surface | existing tests keep working | contenteditable in jsdom is brittle |

**Lean: A.** The acceptance criteria ask for highlighting, Format, undo and an unchanged a11y contract. A meets all four with no new editor dependency. B's extras (line numbers, folding) are outside this ticket's acceptance and can be a later ticket if users ask for them.

### Decision 2 — How highlight.js leaves the first load

**A. `React.lazy` the whole `HighlightedCode`** behind `Suspense`, with a plain `pre` as the fallback. The box swaps when the chunk arrives. The copy button and the overflow region come and go, which is a small shift and a re-announcement.

**B. One async loader.** `code-highlight.util` becomes `loadHighlighter(): Promise<Highlighter>`, a memoised `import()` of a `highlight.loader` module that holds hljs core and every grammar. A `useHighlightedHtml(code, language)` hook returns escaped plain text until the loader resolves, then the highlighted HTML.
- `HighlightedCode` and `CodeInputUI` both use the hook, so the box, padding, font and copy button never change. Only the token colours arrive.
- `markdown-code-renderer.util` stays eager, but it no longer reaches hljs.

| | A (lazy component) | B (async loader + hook) |
|---|---|---|
| Layout shift | box swap | none (colours only) |
| Code fields covered | no (they'd need their own) | yes (one hook) |
| Chunks | one per lazy component | one shared loader chunk |

**Lean: B, with every grammar in a single loader chunk.** Splitting per grammar saves a few KB at the cost of a fetch per language.

The guard has two parts:
- add a highlight.js signature to `check-web-bundle.mjs` (`allowSignatures` stays empty);
- extend `bootstrap-imports.guard.test.ts` so the renderer util can't reach highlight.js.

### Decision 3 — Formatters per language

| Language | Options | Lean |
|---|---|---|
| JSON (Variables, body template, record values) | native `JSON.parse` / `stringify(…, 2)` | **native.** For the body template, swap each unquoted `{{name}}` for a unique quoted sentinel first, then restore it unquoted. Quoted placeholders are ordinary strings. |
| GraphQL | (a) the `graphql` package's `parse`/`print` from `graphql/language`, about 12 KB; it **drops `#` comments**. (b) `prettier/standalone` plus `prettier/plugins/graphql`, about 120 KB on the Format click; keeps comments and prints the way Apollo's tooling does. | **(b) prettier**, imported on the Format click. Losing a user's comments counts as mangling. |
| SQL (Postgres filter) | `sql-formatter` with only its `postgresql` dialect (`formatDialect`), `keywordCase: "preserve"` | **sql-formatter**, imported on click, with a guard: if the result differs from the input once all whitespace is stripped, refuse. Only whitespace may change, so the filter returns the same rows. |
| JSONata | no printer exists. A hand-written AST printer would drop comments and could change precedence. | **Waive formatting** (the issue allows it). Highlight it with a small custom hljs `jsonata` grammar (strings, numbers, `$` variables and functions, `and`/`or`/`in`, comments) that emits existing `.hljs-*` classes, so no new palette tokens. Its footer shows no Format button. |

Every formatter is lazy and refuses rather than mangles: a parse failure changes nothing and shows "Can't format: …" with the parser's line and column.

### Decision 4 — Where Format and its message live

The **Format** button and a `role="status"` line go in `CodeFieldUI`'s footer, under the helper text. Shift+Alt+F is handled on the textarea's `keydown` by `event.code === "KeyF"`, because on a Mac Option+Shift+F types "Ï" and `event.key` doesn't match. A format failure is **not** a validation error: it leaves `aria-invalid` and the helper text alone and clears on the next edit. A read-only field (the lapsed-plan SQL filter) hides Format.

## Tradeoff comparison

| | Extend `CodeInputUI` | Async loader + hook | prettier (GraphQL) + sql-formatter + native JSON | Footer status |
|---|---|---|---|---|
| New dependency | no | no | yes: `prettier` (dev → runtime), `sql-formatter` | no |
| Initial-load change | none | **saves hljs** | none (click-time `import()`) | none |
| Spread to spec | Yes | Yes | Yes | Yes |

## Recommendation

1. A new `CodeFieldUI` (`components/CodeField.component.tsx`) wraps `TextField` + `CodeInputUI` with a footer (Format, status). It takes `language: "json" | "json-template" | "graphql" | "sql" | "jsonata"` and every editable code field uses it.
2. `CodeInputUI` stays the editor. Format and the chip inserts replace text through one `replaceText` util (`execCommand("insertText")`, with a value-set fallback), so Ctrl/Cmd+Z undoes them.
3. Highlighting goes through `loadHighlighter()` and `useHighlightedHtml`. `HighlightedCode`, `CodeInputUI` and the Markdown renderer render escaped plain text in the same box until the loader resolves. One `highlight.loader` chunk carries hljs and every grammar, including a new `jsonata` grammar.
4. `check-web-bundle.mjs` gets a highlight.js signature, `bootstrap-imports.guard.test.ts` forbids it, and the budget ratchets down with `--write-baseline`.
5. Formatters load on the Format click:
   - native JSON, with placeholder sentinels for `json-template`;
   - `prettier/standalone` + `plugins/graphql` for GraphQL;
   - `sql-formatter` (postgresql) for SQL, behind the whitespace-only guard;
   - JSONata is not formatted (waived: no printer exists).
6. Highlighting is skipped (plain text) above 50,000 characters, and Format refuses above 200,000 characters with a message. Both are constants.
7. In scope: the six fields in the table above, record JSON and geometry included. TransformEditor, FilterSqlEditor and DynamicRecordField lose their inline monospace.
8. Tests: Tab leaves each code field, Format and undo, refusal leaves the text unchanged, placeholders survive, and axe passes everywhere. Stories cover `CodeFieldUI` (each language, formatted and unformatted, error, read-only, large) and the fields that have none yet (BodyTemplate, TransformEditor).

## Open questions

1. **prettier's runtime cost on the Format click** (about 120 KB, once per session, in its own chunk). Is that acceptable against `graphql`'s print at about 12 KB, which drops comments? **Lean: prettier.** It's paid only by someone who presses Format on a GraphQL query, and keeping comments is the "never mangles" criterion.
2. **Line numbers.** Should `CodeFieldUI` add a line-number gutter, given the error message cites a line? **Lean: no.** The message names line and column, and a gutter would need its own scroll sync on top of the textarea overlay.
3. **Record values (DynamicRecordField) in scope?** The issue left it to discovery. **Lean: yes.** They are typed JSON and GeoJSON, and an explicit Format fits #757's reason for removing format-on-blur.
4. **The body template's unquoted placeholders inside a value position** (`{"page":{{pageNumber}}}`). Sentinel swap, or teach a tolerant JSON tokenizer? **Lean: sentinel swap.** It restores byte-for-byte and the parse stays native.
5. **Shift+Alt+F inside a dialog.** Does any dialog already bind it? **Lean: none does** (the survey found no global key handlers on these screens). The handler sits on the textarea and calls `preventDefault` only when it formats.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A because formatting is a client-side edit to an unsaved draft. Saves keep their existing job locks.
- **Accuracy & auditability:** N/A because nothing is recorded server-side. The SQL whitespace guard keeps a saved filter's meaning, which is the correctness that matters here.
- **Failure modes:** if the loader or formatter chunk fails to fetch (offline, or a deploy swapped hashes), highlighting stays plain and Format reports "Couldn't load the formatter. Try again." **Lean: fail soft.** Nothing is lost and the field stays editable.
- **Scale & unbounded growth:** large GeoJSON and pasted payloads. **Lean:** the 50,000 / 200,000 character constants above. No worker is needed: native JSON at the cap is milliseconds, and prettier and sql-formatter at 200 KB stay well under a second.
- **Multi-tenancy:** N/A because the change is client-side only and identical for every org and tier.
- **Contract stability:** N/A because no API or model changes. Fields accept and send exactly what they did before. `CodeFieldUI`'s `language` union is the one extension point for a later language.
- **Data lifecycle:** N/A because nothing is stored.
- **Egress:** no new external host. The chunks come from the app's own origin, so `subprocessor-browser-egress.guard` is unaffected.

## What this doesn't decide

- CodeMirror and its extras (line numbers, folding, bracket matching): a later ticket if users ask for them.
- Autocomplete, introspection and linting: out of scope per the issue.
- Formatting read-only views: out of scope. They share the lazy loader, but they get no Format button.
- JSONata formatting: waived until a maintained printer exists.

## Next step

`docs/CODE_FIELDS.spec.md` pins:
- `CodeFieldUI` and its props;
- `replaceText`;
- `loadHighlighter` and `useHighlightedHtml`;
- the formatter module's `format(language, text): Promise<{ ok: true; text } | { ok: false; reason }>`;
- the size constants;
- the bundle signature.

`docs/CODE_FIELDS.plan.md` then likely slices it into six steps:
1. the async highlighter and hook, which takes hljs out of the first load and ratchets the budget;
2. `replaceText` and undoable chip inserts;
3. `CodeFieldUI` and Format, with JSON and the template;
4. the GraphQL and SQL formatters;
5. the JSONata grammar, then migrating the remaining fields;
6. docs: the release note and the ACR note.
