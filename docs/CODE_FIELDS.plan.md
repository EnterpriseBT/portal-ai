# Code fields: format and highlight, IDE-style — Plan

**This plan gives every code field a shared editor that highlights and formats, and takes highlight.js out of the first load. The work is sequenced test-first: the loader comes first, then the editor, then the formatters, then the field migrations.**

Spec: `docs/CODE_FIELDS.spec.md`. Discovery: `docs/CODE_FIELDS.discovery.md`. Issue: #1220. It builds on #1164's `CodeInputUI` and on #1131's bundle check.

There are six slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1220-code-fields`**: one feature, one PR (`docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

```bash
cd apps/web && npm run test:unit -- --testPathPattern='<file>'
npm run lint && npm run type-check          # at every slice boundary (root, whole monorepo)
npm run build && npm run lint:web-bundle     # slices 1, 4 and 6
```

Each slice runs the same loop:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run lint and type-check.
5. Move to the next slice.

Sequencing rationale:

1. The **lazy highlighter** comes first. It is self-contained, it shrinks the first load on its own, and every later slice renders through its hook.
2. **`replaceText`** is a leaf util. The chip inserts use it now and Format uses it in slice 3.
3. **`CodeFieldUI` with JSON formatting** needs slices 1–2. Native JSON keeps this slice free of new dependencies, and its story lets you review the editor in Storybook early.
4. The **GraphQL and SQL formatters** add the two dependencies in isolation, so their chunk sizes and the SQL-fragment risk get measured on their own.
5. The **JSONata grammar and the field migrations** need everything above. The six fields switch over in one slice, each with its own test edits.
6. **Docs and the release-note wording** come last, from the finished behaviour.

---

## Slice 1 — Lazy highlighter; highlight.js leaves the first load

`HighlightedCode`, the Markdown code renderer and `CodeInputUI` move to highlighting through `loadHighlighter()`. Each renders plain text in the same box until the loader resolves. The bundle check learns to spot highlight.js.

**Files**

- **New:**
  - `apps/web/src/utils/highlight.loader.ts` (spec §1), with the current nine grammars;
  - `apps/web/src/__tests__/code-highlight.util.test.tsx`;
  - `apps/web/src/__tests__/code-lazy-imports.guard.test.ts` (all three §9 rules; the prettier and sql-formatter rules pass trivially until slice 4);
  - `release-notes/unreleased/1220-code-fields.md` (`kind: feature`, a draft sentence finalised in slice 6).
- **Edit:**
  - `apps/web/src/utils/code-highlight.util.ts` (§3): `CodeLanguage` starts as `"json" | "graphql"` and widens in slices 3 and 5;
  - `components/CodeInput.component.tsx` and `components/HighlightedCode.component.tsx` (§4, §7's `CodeInputUI` note);
  - `__tests__/CodeInput.test.tsx`, `HighlightedCode.test.tsx` and `markdown-code-renderer.util.test.tsx`, so assertions on highlighted HTML wait for the load (`findBy…`);
  - `scripts/check-web-bundle.mjs` (`SIGNATURES.highlightjs`);
  - `apps/web/bundle-budget.json` (ratcheted).

**Steps**

1. **Tests:**
   - the spec's `code-highlight.util` cases 1–7;
   - the guard's 3 cases;
   - the `CodeInput` (+2), `HighlightedCode` (+2) and markdown renderer (+1) cases.
   Run them and watch them fail.
2. **Implement** the loader, the hook and the two component swaps. Delete `highlightToHtml`.
3. `npm run build`, then:
   - **confirm the marker** `did you forget to load/include a language module` appears in the loader chunk and not in `index-*.js`;
   - run `npm run lint:web-bundle` (it should report the saving), then ratchet with `-- --write-baseline`.
4. Lint and type-check.

**Done when:**
- the cases pass;
- `lint:web-bundle` passes with the highlight.js signature on a smaller baseline;
- the dashboard's network log in `npm run dev` shows no highlight.js chunk until a code block renders.

**Risk:**
- Minification could drop or rewrite the marker string. If it does, pick another one from the built chunk, as #1131 did, and note it in the commit.
- Existing tests that assert on highlighted HTML synchronously need `await`.

---

## Slice 2 — Undoable text replacement

Adds `replaceText` (§5) and routes the #1164 chip inserts through it, so Ctrl/Cmd+Z undoes an insert.

**Files**

- **New:**
  - `apps/web/src/utils/replace-text.util.ts`;
  - `__tests__/replace-text.util.test.ts`.
- **Edit:**
  - `workflows/RestApiConnector/utils/use-caret-insert.util.ts`;
  - `workflows/RestApiConnector/__tests__/GraphqlRequestFields.test.tsx`, so the existing caret-insert cases still pass through the jsdom fallback.

**Steps**

1. **Tests:** `replace-text.util` cases 1–3, with `execCommand` stubbed on `document`. Run them and watch them fail.
2. **Implement** `replaceText`, then use it in `insertToken`, falling back to `onChange`.
3. Lint and type-check.

**Done when:**
- the cases pass;
- the existing chip tests are unchanged and green;
- a manual check in Storybook shows Ctrl+Z removing an inserted `$after`.

**Risk:**
- Insert, then set the caret. React re-renders from the input event, so the caret restore must still run in `useLayoutEffect`.

---

## Slice 3 — `CodeFieldUI` and JSON formatting

The shared editor with its Format footer, the shortcut and the status line. It formats `json` and `json-template`. `graphql` and `sql` are not formattable yet, so they show no button.

**Files**

- **New:**
  - `apps/web/src/utils/code-format.util.ts` (§6): `json` and `json-template`, the size limit, and the load-failure shape;
  - `components/CodeField.component.tsx` (§7);
  - `__tests__/code-format.util.test.ts`;
  - `__tests__/CodeField.test.tsx`;
  - `apps/web/src/stories/CodeField.stories.tsx` (JSON and template: unformatted, formatted, failure, large, loading, read-only).
- **Edit:** `utils/code-highlight.util.ts`, to widen `CodeLanguage` with `"json-template"`.

**Steps**

1. **Tests:**
   - `code-format.util`:
     - the json cases (4);
     - the json-template cases (4);
     - "over `FORMAT_MAX_CHARS` is refused" (1);
   - `CodeField` cases 1–13, using `language="json"` and an injected `format` where a case needs pending or failure.
   Run them and watch them fail.
2. **Implement** the sentinel scanner, the JSON error positions, `CodeFieldUI` (merged ref, the footer gate, the `mousedown` `preventDefault`, the `code === "KeyF"` shortcut, and the status that clears on change).
3. Build Storybook (`npm run storybook` in web) and walk the stories in both themes.
4. Lint and type-check.

**Done when:**
- the 9 + 13 cases pass, with axe;
- the CodeField stories render;
- you've signed off on the editor in Storybook before slice 4.

**Risk:**
- JSON error positions differ between engines. Assert only the `line L, column C` shape, from a computed position, and allow the generic reason as the fallback.

---

## Slice 4 — GraphQL and SQL formatters

Adds the two dependencies behind `import()` and makes `graphql` and `sql` formattable.

**Files**

- **Edit:**
  - `apps/web/package.json` (`prettier` moves to dependencies, `sql-formatter` ^15.10.0 is added) and `package-lock.json`;
  - `utils/code-format.util.ts`;
  - `utils/code-highlight.util.ts` (`CodeLanguage` gains `"sql"`);
  - `__tests__/code-format.util.test.ts`;
  - `stories/CodeField.stories.tsx` (GraphQL and SQL states).

**Steps**

1. **Spike first, as the first test:** run `sql-formatter` on five real filter fragments (bare conditions with `and`/`or`, `in (…)`, `ilike`, quoted literals holding spaces, and casts). Record each output in the test as an expected value.
   - If more than one is refused by the guard or reads badly, stop and bring it back to the spec before going on.
2. **Tests:**
   - the graphql cases (4) and the sql cases (3);
   - "a rejected import gives the load-failure reason" (1), mocking the dynamic import.
   Run them and watch them fail.
3. **Implement:** prettier standalone with the graphql plugin; `formatDialect` with postgresql and the whitespace guard; the parse-error reasons.
4. `npm run build`:
   - check that prettier and sql-formatter each land in their own chunk, outside `index-*.js`;
   - record their brotli sizes in the commit message;
   - run `lint:web-bundle`, which must not grow.
5. Lint and type-check.

**Done when:**
- every `code-format.util` case passes (≈16);
- the guard still passes;
- the first load is unchanged from slice 1's baseline.

**Risk:**
- prettier's browser build may need `prettier/plugins/estree` even for GraphQL. If it does, import it in the same dynamic block. It doesn't affect the first load.

---

## Slice 5 — JSONata highlighting and the field migrations

Every code field moves onto `CodeFieldUI` (§8). Transform highlights through the new grammar.

**Files**

- **New:**
  - `apps/web/src/utils/jsonata-grammar.util.ts`;
  - `__tests__/jsonata-grammar.util.test.ts`;
  - `workflows/RestApiConnector/stories/{BodyTemplateField,TransformEditor}.stories.tsx`.
- **Edit:**
  - `utils/highlight.loader.ts` (register `jsonata`);
  - `utils/code-highlight.util.ts` (`CodeLanguage` gains `"jsonata"`);
  - `workflows/RestApiConnector/{GraphqlRequestFields,BodyTemplateField,TransformEditor}.component.tsx`;
  - `components/FilterSqlEditor.component.tsx`;
  - `components/DynamicRecordField.component.tsx`;
  - their tests (+12, per the spec's "Existing suites" table, minus the slice-1 rows);
  - the `GraphqlRequestFields` and `FilterSqlEditor` stories (a "minified" state).

**Steps**

1. **Tests:**
   - the `jsonata-grammar` cases 1–5;
   - the per-field cases: GraphqlRequestFields +3, BodyTemplateField +1, TransformEditor +2, FilterSqlEditor +2, DynamicRecordField +1.
   Run them and watch them fail.
2. **Implement:**
   - the grammar;
   - the five component swaps;
   - remove the inline `style` monospace and `codeEditorSx`, and the body template's `maxRows`.
3. Run each touched suite, plus `dialog-contract.guard`, `component-axe.guard` and the Create and Edit EntityRecord dialog tests (they render `DynamicRecordField`).
4. Lint and type-check.

**Done when:**
- the field cases pass with axe;
- no code field renders a raw monospace `TextField`;
- `grep -n 'fontFamily: "monospace"' apps/web/src/components/FilterSqlEditor.component.tsx apps/web/src/workflows/RestApiConnector/TransformEditor.component.tsx` is empty.

**Risk:**
- `DynamicRecordField`'s `inputRef` and `focusFirstInvalidField` must still reach the textarea. The merged ref covers both, and the dialog tests catch it if it doesn't.
- The body template's label structure: keep the existing `Typography` + tooltip header and pass `aria-label`.

---

## Slice 6 — Docs, release note, final bundle check

**Files**

- **Edit:**
  - `release-notes/unreleased/1220-code-fields.md` (the final sentence, e.g. "Code fields now highlight and have a Format button (Shift+Alt+F) for JSON, GraphQL and SQL, and pages without code load faster.");
  - `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (the evaluated-build note; 2.1.2's evidence names the code fields, which Tab leaves).

**Steps**

1. **Tests:** `npm run lint:release-notes`, plus the ACR's doc guards (`lint:doc-pointers` and the permission-copy guard), run red first if the note is still the draft.
2. Run the full Static Checks set locally:
   - `npm run build`
   - `npm run type-check`
   - `npm run lint`
   - `npm run lint:web-bundle`
   - `npm run format:check`
3. Run the web unit suite for every touched file.

**Done when:** every Static Check passes locally and the note reads in the user's terms.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Lazy loader and hook; highlight.js out of the first load | ~15 cases; `lint:web-bundle` smaller with the signature |
| 2 | `replaceText`; undoable chip inserts | 3 cases; chip tests green |
| 3 | `CodeFieldUI`; JSON and template Format | ~22 cases; Storybook sign-off |
| 4 | GraphQL (prettier) and SQL (sql-formatter) | ~8 cases; chunk sizes recorded; first load flat |
| 5 | JSONata grammar; six fields migrated | ~14 cases; dialog and axe guards |
| 6 | Release note; ACR | full Static Checks |

## Cross-slice notes

- **`CodeLanguage` widens step by step**: slice 1, then 3 (`json-template`), 4 (`sql`) and 5 (`jsonata`). `isFormattable` widens in 3 and 4. So no slice references a language that a later slice adds.
- **Tests that wait on the async highlighter:** use `findBy…` or `await loadHighlighter()` before the assertion. Never use fake timers, since the import is a real dynamic import in jest's ESM mode.
- **Bundle baseline:** ratchet it once, in slice 1. Slices 4–6 must leave it flat. A growth means a formatter leaked into the first load, and the guard test should already have caught it.
- **Doc sync:**
  - no Help glossary, FAQ or troubleshooting entry changes (no new concept, refusal or server error);
  - the ACR (slice 6);
  - the release note (slices 1 and 6);
  - no in-workflow example copy changes, though `EXAMPLE_TRANSFORM` stays valid JSONata and should highlight correctly in slice 5's story.
- **Core:** untouched. The JSONata grammar emits only the classes `codeBlockRules` already colours, so `theme-contrast.test.ts` needs nothing.

## Next step

Once this plan is confirmed, implementation starts on `feat/1220-code-fields` with slice 1, tests first, one commit per slice. I'll stop for your Storybook review after slice 3.
