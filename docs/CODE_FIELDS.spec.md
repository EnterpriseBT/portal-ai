# Code fields: format and highlight, IDE-style — Spec

**Issue:** [EnterpriseBT/portal-ai#1220](https://github.com/EnterpriseBT/portal-ai/issues/1220) · **Discovery:** `docs/CODE_FIELDS.discovery.md`

This spec pins three things: the shared code editor (`CodeFieldUI`), the lazy highlighter that takes highlight.js out of the first load, and the click-time formatters. It also pins how the six code fields in `apps/web` move onto them. The change is web only. There is no API, model, migration or theme-palette change.

## Key decisions (flag for review)

1. **The editor is still `CodeInputUI`** (a textarea over highlighted text), wrapped by a new `CodeFieldUI` with Format (and an optional Copy) as icon buttons floating over the field's top-right corner (amended after the slice 5 review; first a text button in a footer). CodeMirror is out.
2. **Highlighting loads through one async loader** (`loadHighlighter`) and one hook (`useHighlightedHtml`). Until it resolves, code renders as escaped plain text in the same box. One `highlight.loader` chunk holds hljs core and every grammar.
3. **Formatters load on the Format click:**

   | Language | Formatter |
   |---|---|
   | JSON | native `JSON.parse`/`stringify` |
   | JSON template | native, with placeholder sentinels |
   | GraphQL | `prettier/standalone` + `prettier/plugins/graphql`, which keeps comments |
   | SQL | `sql-formatter` (postgresql), behind a whitespace-only guard |

   JSONata is highlighted, not formatted. That is waived because no printer exists.
4. **Format and the caret inserts are undoable.** They replace text through `document.execCommand("insertText")`. Where that fails (jsdom), they fall back to `onChange`, without undo.
5. **A format failure changes nothing.** It shows a `role="status"` message under the field (taking room only while there is one) and leaves `aria-invalid` and the helper text alone. The message clears on the next change.
6. **Limits** (constants):
   - highlighting is skipped above 50,000 characters;
   - Format refuses above 200,000 characters.
7. **Failure mode: fail soft.** If a chunk fails to load, highlighting stays plain and Format reports "Couldn't load the formatter. Try again." The memoised loader resets, so a later attempt retries.
8. **The Shift+Alt+F shortcut** is matched on `event.code === "KeyF"`, so it works on macOS, where Option+Shift+F types "Ï".

## Scope

### In scope

- The shared editor, loader, formatters and JSONata grammar (Surface §1–§7).
- Six fields: GraphQL Query, GraphQL Variables, the POST body template, Transform (JSONata), the SQL filter, and record `json`/`array`/`geometry` values.
- `HighlightedCode` and the Markdown code renderer move to the lazy loader.
- The bundle signature, the guard tests and the budget ratchet.
- Stories, the release note and the ACR evaluated-build note.

### Out of scope

- CodeMirror, line numbers, folding and bracket matching.
- Autocomplete, introspection and linting.
- Formatting read-only views.
- Formatting JSONata.
- Any change to what a field accepts or how the server validates it.

## Surface

All paths are under `apps/web/src/` unless noted.

### §1 `utils/highlight.loader.ts` (new)

The only module that statically imports `highlight.js`:
- core plus the grammars `javascript`, `typescript`, `python`, `csharp`, `json`, `sql`, `bash`, `yaml` and `graphql`;
- `jsonata` from §2.

```ts
export interface Highlighter {
  /** Escaped, highlighted HTML, or null for an unregistered language or a throw. */
  highlight(code: string, language: string): string | null;
}
export const highlighter: Highlighter; // hljs.highlight(code, { language, ignoreIllegals: true }).value
```

### §2 `utils/jsonata-grammar.util.ts` (new)

`export function jsonata(hljs: HLJSApi): Language`. It emits only classes that `codeBlockRules` already colours (`packages/core/src/ui/ThemeProvider.tsx:89-126`), so the palette is unchanged:

| Class | Matches |
|---|---|
| `comment` | `/* … */` |
| `string` | `"…"`, `'…'` |
| `number` | numbers |
| `built_in` | `$name(` |
| `variable` | `$name`, `$$`, `$` |
| `keyword` | `and`, `or`, `in` |
| `literal` | `true`, `false`, `null` |

### §3 `utils/code-highlight.util.ts` (rewritten; no static hljs import)

```ts
export type CodeLanguage = "json" | "json-template" | "graphql" | "sql" | "jsonata";
export const HIGHLIGHT_MAX_CHARS = 50_000;
/** Memoised `import("./highlight.loader")`; a rejection clears the memo so the next call retries. */
export function loadHighlighter(): Promise<Highlighter>;
/** The loaded highlighter, or null before it resolves (so a remount doesn't flash plain text). */
export function peekHighlighter(): Highlighter | null;
/**
 * Highlighted HTML for `code`, or null meaning "render it as plain text":
 * no language, still loading, a load failure, or code over HIGHLIGHT_MAX_CHARS.
 * `json-template` highlights as `json`.
 */
export function useHighlightedHtml(code: string, language: string | undefined): string | null;
```

`highlightToHtml` and the old `CodeInputLanguage` are removed, and their callers move to the hook. Per the no-compat-alias rule there are no re-exports.

### §4 `components/HighlightedCode.component.tsx` and `utils/markdown-code-renderer.util.tsx` (edit)

- `HighlightedCode`:
  - drops every `highlight.js` import;
  - its `highlighted` memo becomes `useHighlightedHtml(code, language)`;
  - `HighlightLanguage` and its props are unchanged.
- The plain `<code>{code}</code>` branch is the loading state. The box, padding, copy button and overflow region are identical in both states.
- `markdown-code-renderer.util.tsx` is unchanged in shape. It no longer reaches hljs transitively, so `main.tsx` stays as it is.

### §5 `utils/replace-text.util.ts` (new) and `use-caret-insert.util.ts` (edit)

```ts
/**
 * Replaces [start, end) of a focused text control with `text` through the
 * browser's editing path (execCommand "insertText"), so Ctrl/Cmd+Z undoes it,
 * and fires the control's input event (React's onChange). Returns false when
 * the browser refused (jsdom, or execCommand unavailable); the caller then
 * applies the change through onChange.
 */
export function replaceText(el: HTMLTextAreaElement | HTMLInputElement, start: number, end: number, text: string): boolean;
```

`useCaretInsert` (`workflows/RestApiConnector/utils/use-caret-insert.util.ts:17-30`) tries `replaceText(el, start, end, inserted)` for the slice the insert changed, then puts the caret at `next.caret`. Only when that fails does it fall back to today's `onChange(next.text)` path. The `insert` callbacks' contract is unchanged.

### §6 `utils/code-format.util.ts` (new)

```ts
export type FormattableLanguage = "json" | "json-template" | "graphql" | "sql";
export type FormatResult = { ok: true; text: string } | { ok: false; reason: string };
export const FORMAT_MAX_CHARS = 200_000;
export function isFormattable(language: CodeLanguage): language is FormattableLanguage;
export function formatCode(language: FormattableLanguage, text: string): Promise<FormatResult>;
```

Rules that apply to every language:
- Whitespace-only text returns `{ ok: true, text }` unchanged.
- Text over `FORMAT_MAX_CHARS` returns `{ ok: false, reason: "Too large to format (over 200,000 characters)." }`.
- A trailing newline from a formatter is trimmed.
- A formatter `import()` that rejects returns `{ ok: false, reason: "Couldn't load the formatter. Try again." }`.
- Each formatter is imported only through `import()` inside this module.

Rules per language:

**`json`** and **`json-template`** (amended in slice 3)
- Format re-indents in place with `layoutJson` (`utils/json-layout.util.ts`), a strict, iterative JSON scanner that changes only the whitespace between tokens (2 spaces a level, `{}` and `[]` kept compact). It replaces the `JSON.parse`/`JSON.stringify` round trip, which rounded large integers (`12345678901234567890` → `12345678901234567000`), rewrote `1.0` and `\u00e9`, and dropped duplicate keys. Current V8 also no longer reports a parse position.
- An invalid input returns `Can't format: the JSON isn't valid at line L, column C.`, with the scanner's own position, so it's the same in every browser.
- `json-template` takes `{{name}}` as a value wherever one may stand, so no sentinels are needed. Placeholders inside strings are ordinary characters.
- Nesting past `JSON_LAYOUT_MAX_DEPTH` (64) returns `Can't format: the JSON nests more than 64 levels deep.`, because indentation grows with depth squared.

**`graphql`**
- Formats with `format(text, { parser: "graphql", plugins: [graphqlPlugin], printWidth: 80 })` from `prettier/standalone`.
- A `SyntaxError` with `loc.start` returns `Can't format: the query isn't valid at line L, column C.`

**`sql`**
- Formats with `formatDialect(text, { dialect: postgresql, keywordCase: "preserve", tabWidth: 2 })` from `sql-formatter`.
- **Guard:** if `out.replace(/\s+/g, "") !== text.replace(/\s+/g, "")`, it returns `{ ok: false, reason: "Can't format this filter without changing it." }`.
- A parse error returns `Can't format: the SQL isn't valid at line L, column C.` when the message carries a line and column, and `Can't format: the SQL isn't valid.` otherwise.

New `apps/web` dependencies:
- `prettier` moves from devDependencies to dependencies (~3.8.1);
- `sql-formatter` ^15.10.0 is added.

### §7 `components/CodeField.component.tsx` (new): `CodeFieldUI`, pure UI

```ts
export interface CodeFieldUIProps {
  value: string;
  onChange: (value: string) => void;
  language: CodeLanguage;
  label?: string;            // the TextField label; omit when the caller labels the field another way
  "aria-label"?: string;     // the textarea's name when there's no label
  onBlur?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  inputRef?: React.Ref<HTMLTextAreaElement>;  // merged with CodeFieldUI's own ref
  minRows?: number;          // default 3
  placeholder?: string;
  required?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  error?: boolean;           // drives TextField error + aria-invalid
  helperText?: React.ReactNode;
  size?: "small" | "medium";
  /** Injectable for tests and stories; defaults to formatCode. */
  format?: (language: FormattableLanguage, text: string) => Promise<FormatResult>;
}
```

- **Render:** a `Stack` holding:
  - a `TextField` (`multiline`, `fullWidth`, `inputLabel.shrink`, `input.inputComponent: CodeInputUI`, `htmlInput: { language, minRows, "aria-invalid": error, readOnly, spellCheck: false, "aria-label" }`);
  - then, in `[data-code-field-actions]` (absolutely positioned over the field's top-right corner by the theme, both JSONs; colours from `codeInputRules`), icon buttons:
    - **Format**, only when `isFormattable(language) && !readOnly && !disabled`: an `IconButton` named "Format" ("Formatting…" while it runs, `aria-disabled`), `aria-keyshortcuts="Shift+Alt+F"`, a tooltip "Format (Shift+Alt+F)", calling `preventDefault` on `mousedown` so the field keeps focus;
    - **Copy**, when `copyable` (every migrated field passes it, read-only ones included): named "Copy code", then "Copied" for 2 seconds;
  - then, under the field, the last failure reason (`[data-code-field-status]`, indented like helper text) and a visually hidden `StatusMessage` mounted for the field's lifetime.
- **While a format runs:** the button reads "Formatting…" and is `aria-disabled`, and a second activation is ignored.
- **On `{ ok: true }` with changed text:** when the result is at most `UNDOABLE_FORMAT_MAX_LINES` (200) lines, `replaceText(el, 0, value.length, text)`, falling back to `onChange(text)`. A larger result goes straight to `onChange(text)` and the field offers its own **Undo format** ("Formatted. Ctrl+Z can't undo a format this large."), cleared by the next edit. Amended from the smoke walk: Chrome's `insertText` grows with the line breaks it inserts (~150 ms at 200 lines, 68 s at 8,400), which froze the page on a large value.
- **On unchanged text:** nothing.
- **On `{ ok: false }`:** the status shows the reason and the value is untouched.
- **Clearing:** any `onChange` clears the status.
- **Shortcut:** the textarea's `onKeyDown` runs Format when `shiftKey && altKey && !ctrlKey && !metaKey && code === "KeyF"`, calling `preventDefault` only then. Where Format isn't offered, the shortcut does nothing.
- **Unchanged behaviour:** Tab and Shift+Tab are never handled, so they leave the field as today.
- **`CodeInputUI` changes:**
  - `language: CodeLanguage`;
  - it uses `useHighlightedHtml`;
  - when the hook returns null, the `pre` renders `{text}\n` as a React text child;
  - nothing else changes.

### §8 Field migrations

| Field | File | `CodeFieldUI` props | Removed |
|---|---|---|---|
| GraphQL Query | `workflows/RestApiConnector/GraphqlRequestFields.component.tsx:70-100` | `language="graphql"`, `minRows={6}`, existing label, `required`, helper, `inputRef` / `onFocus` from `useCaretInsert` | the raw `TextField` |
| GraphQL Variables | same, `:107-134` | `language="json"`, `minRows={3}` | the raw `TextField` |
| Body template | `workflows/RestApiConnector/BodyTemplateField.component.tsx:51-72` | `language="json-template"`, `aria-label="Body template"`, `minRows={3}`, the existing error / touched / blur wiring | `maxRows={10}` |
| Transform | `workflows/RestApiConnector/TransformEditor.component.tsx:66-84` | `language="jsonata"`, `label="Transform expression"`, `minRows={4}`; no Format | the inline `style` monospace |
| SQL filter | `components/FilterSqlEditor.component.tsx:95-117` | `language="sql"`, `required`, `readOnly`, the existing helper and blur | the inline `style` |
| Record json / array / geometry | `components/DynamicRecordField.component.tsx:234-262` | `language="json"`, `size="small"`, `minRows={4}`, `disabled`, `inputRef`, the existing blur validation | `codeEditorSx` |

The geometry and array fields format as plain JSON. Their blur validation is unchanged, and Format never runs on blur (#757).

### §9 Bundle and guards

- `scripts/check-web-bundle.mjs` `SIGNATURES` gains `highlightjs: { markers: ["did you forget to load/include a language module"] }`. The marker is hljs core's error string; slice 1 confirms it survives minification. `allowSignatures` stays empty.
- `apps/web/bundle-budget.json` ratchets down with `npm run lint:web-bundle -- --write-baseline`.
- `__tests__/code-lazy-imports.guard.test.ts` (new) scans `src/**/*.{ts,tsx}` (tests and stories excluded) and fails on:
  - a static `highlight.js` import outside `utils/highlight.loader.ts`;
  - any static import of `prettier` or `sql-formatter`;
  - any import of `highlight.loader` other than the dynamic one in `code-highlight.util.ts`.

## Migration

None: there is no schema change.

## Seed

None.

## TDD test plan

All web, run with `cd apps/web && npm run test:unit -- --testPathPattern=<file>`. Core has no changes, so `theme-contrast.test.ts` stays green untouched.

### `__tests__/code-highlight.util.test.tsx` (new), ≈ 7

1. `loadHighlighter` resolves once (memoised).
2. A rejected load retries on the next call.
3. The hook returns null, then HTML.
4. Null for an unknown language.
5. Null over `HIGHLIGHT_MAX_CHARS`.
6. `json-template` highlights as json.
7. `peekHighlighter` is non-null after load.

### `__tests__/jsonata-grammar.util.test.ts` (new), ≈ 5

1. Strings, numbers and comments get their classes.
2. `$sum(` is `built_in`.
3. `$x` is `variable`.
4. `and`/`or`/`in` are `keyword`.
5. Typed markup is escaped.

### `__tests__/replace-text.util.test.ts` (new), ≈ 3

1. Uses `execCommand` when present (stubbed) and returns true.
2. Returns false when it's missing or returns false.
3. Selects `[start, end)` before inserting.

### `__tests__/code-format.util.test.ts` (new), ≈ 16

- **json:**
  - minified to 2-space;
  - `"{{cursor}}"` kept;
  - an invalid input gives a line/column reason;
  - whitespace-only is a no-op.
- **json-template:**
  - unquoted `{{pageNumber}}` survives byte-for-byte;
  - a quoted placeholder is untouched;
  - a placeholder inside a longer string is untouched;
  - invalid JSON with placeholders still reports why.
- **graphql:**
  - a one-line query becomes multi-line;
  - `# comments` are kept;
  - `parse(print)` is equivalent (tokens other than whitespace unchanged);
  - invalid input gives a line/column reason.
- **sql:**
  - `a > 1 and (b = 2 or c = 'x  y')` formats with only whitespace changed;
  - the guard refuses when a stubbed formatter changes a token;
  - an invalid input gives a reason.
- **all:**
  - over `FORMAT_MAX_CHARS` is refused;
  - a rejected import gives the load-failure reason.

### `__tests__/CodeField.test.tsx` (new), ≈ 13

1. Label, helper text and `aria-invalid` are wired.
2. Highlighted once loaded, plain before.
3. Format applies the formatted text via `onChange` (jsdom fallback).
4. Shift+Alt+F (`code: "KeyF"`) formats.
5. Alt+Shift with another key does nothing.
6. A failure shows the reason in `role="status"`, leaves the value unchanged and leaves `aria-invalid` alone.
7. The next change clears the status.
8. "Formatting…" while pending, and a second click is ignored.
9. No Format for `jsonata`, `readOnly` or `disabled`.
10. **Tab leaves the field** (`user.tab()` moves focus to the next control).
11. A mousedown on Format keeps the textarea focused.
12. `inputRef` is merged.
13. Axe passes, with and without the failure status.

### Existing suites (edited), ≈ 14 net new

| Suite | New cases |
|---|---|
| `CodeInput.test.tsx` | plain while loading, highlighted after (+2) |
| `HighlightedCode.test.tsx` | the same box and copy button before and after load (+2) |
| `markdown-code-renderer.util.test.tsx` | still highlights after load (+1) |
| `GraphqlRequestFields.test.tsx` | Format on Query and on Variables, and Tab leaves Query (+3) |
| `BodyTemplateField.test.tsx` | formats an unquoted-placeholder template (+1) |
| `TransformEditor.test.tsx` | no Format button, and JSONata highlights (+2) |
| `FilterSqlEditor.test.tsx` | formats, and read-only has no Format (+2) |
| `DynamicRecordField.test.tsx` | a json value formats, and blur still only validates (#757) (+1) |

Every one of these suites keeps its axe call.

### Guards, ≈ 3

`code-lazy-imports.guard.test.ts`: one case per rule in §9.

### Stories (not counted)

- `stories/CodeField.stories.tsx`: each language, unformatted and formatted, a failure, read-only, large (60,000 characters, plain), loading.
- `workflows/RestApiConnector/stories/BodyTemplateField.stories.tsx` and `TransformEditor.stories.tsx` (new).
- The existing `GraphqlRequestFields` and `FilterSqlEditor` stories gain a "minified" state.

**Totals ≈ 61 cases.**

## Acceptance criteria

- [ ] **Variables:** pasting `{"first":50,"after":"{{cursor}}"}` into GraphQL Variables and pressing Format (or Shift+Alt+F) gives 2-space JSON with `"{{cursor}}"` unchanged.
- [ ] **Query:** a one-line GraphQL query formats to an indented multi-line query. Its comments survive, and the endpoint's preview returns the same records.
- [ ] **Body template:** `{"page":{{pageNumber}},"size":50}` formats to indented JSON with `{{pageNumber}}` still unquoted.
- [ ] **SQL filter:** it formats, and Run preview returns the same rows before and after.
- [ ] **Unparsable content:** Format changes nothing and says why under the field (with a line and column where the parser gives one). The field's error state doesn't change.
- [ ] **Undo:** Ctrl/Cmd+Z after a Format restores the previous text in Chrome, Firefox and Safari. A chip insert is undoable the same way.
- [ ] **Highlighting:** all six fields highlight in both themes. Transform shows no Format button, and neither does the read-only SQL filter.
- [ ] **Keyboard:** Tab and Shift+Tab leave every code field. Labels, error text and `aria-invalid` behave as before, and axe passes in every field's tests.
- [ ] **First load:**
  - a page with no code (the dashboard) downloads no highlight.js, prettier or sql-formatter chunk;
  - `lint:web-bundle` passes with the highlight.js signature and the ratcheted, smaller baseline.
- [ ] **Code still highlights:** a portal answer's fenced code block, the job detail JSON and a code field highlight once the loader arrives, showing the same box in plain text until then.
- [ ] **Large input:** a 60,000-character GeoJSON value renders plain and stays responsive to typing. Format on more than 200,000 characters refuses with a message.

## Risks & rollback

- **`execCommand("insertText")` is deprecated.** It is still implemented in every target browser. If one drops it, `replaceText` returns false and the fields fall back to `onChange`: Format still works but isn't undoable. This is detected by the smoke's undo step, and no data is at risk.
- **sql-formatter on a bare condition fragment** could reflow it in a way that changes meaning. The whitespace-only guard refuses that case, so the worst outcome is "Can't format this filter", never a changed filter.
- **prettier's size on the first GraphQL Format** (est. ~120 KB brotli, its own chunk). A failed load is handled by the fail-soft reason. The plan measures it in slice 4 and records it on the PR.
- **Plain-text flash** for the first code block on a page. This is intended: the box doesn't move. `peekHighlighter` avoids a second flash on remount.
- **Rollback:** revert the PR. Nothing persisted changes shape.

## Files touched

- **New:**
  - `utils/highlight.loader.ts`
  - `utils/jsonata-grammar.util.ts`
  - `utils/replace-text.util.ts`
  - `utils/code-format.util.ts`
  - `components/CodeField.component.tsx`
  - `stories/CodeField.stories.tsx`
  - `workflows/RestApiConnector/stories/{BodyTemplateField,TransformEditor}.stories.tsx`
  - tests: `__tests__/{code-highlight.util,jsonata-grammar.util,replace-text.util,code-format.util,CodeField,code-lazy-imports.guard}.test.ts(x)`
  - `release-notes/unreleased/1220-code-fields.md` (`kind: feature`)
- **Edit:**
  - `utils/code-highlight.util.ts`
  - `components/CodeInput.component.tsx`
  - `components/HighlightedCode.component.tsx`
  - `workflows/RestApiConnector/utils/use-caret-insert.util.ts`
  - `workflows/RestApiConnector/{GraphqlRequestFields,BodyTemplateField,TransformEditor}.component.tsx`
  - `components/FilterSqlEditor.component.tsx`
  - `components/DynamicRecordField.component.tsx`
  - the existing tests and stories named above
  - `apps/web/package.json` and `package-lock.json`
  - `scripts/check-web-bundle.mjs`
  - `apps/web/bundle-budget.json`
  - `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (evaluated-build note; 2.1.2 evidence names the code fields)

## Next step

`docs/CODE_FIELDS.plan.md` slices this into roughly six TDD commits on `feat/1220-code-fields`:

1. The lazy highlighter: §1, §3, §4, the signature, the guard and the ratchet.
2. `replaceText` and undoable chip inserts.
3. `CodeFieldUI`, with JSON and JSON-template formatting.
4. The GraphQL and SQL formatters (the new dependencies).
5. The JSONata grammar and the field migrations.
6. Stories, the release note and the ACR note.
