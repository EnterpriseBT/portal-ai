# CODE_FIELDS — Smoke Suite

Manual smoke test for [#1220](https://github.com/EnterpriseBT/portal-ai/issues/1220). It covers two changes:
- every code field highlights like an editor, with Format (an icon button in its top-right corner, and Shift+Alt+F) for JSON, JSON templates, GraphQL and SQL, and a Copy button beside it;
- highlight.js and the formatters load only with the first code that needs them.

**Branch under test:** `feat/1220-code-fields` (PR [#1221](https://github.com/EnterpriseBT/portal-ai/pull/1221)).

Steps are agent-walkable unless tagged `— manual` (a human's judgment or a second browser) or `— backend` (a command, not a browser).

## Preflight

### Environment

- [ ] `git checkout feat/1220-code-fields && git pull --ff-only`
- [ ] `npm install`. The branch adds `sql-formatter` and moves `prettier` into web's dependencies. There is no migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
  - If the dev server was already running before `npm install`, restart it: Vite pre-bundles the formatters at startup.
- [ ] Signed in to the dev org.
  - The release-notes notice, if showing, is dismissed.

### Fixtures

- [ ] **An entity with a `json` column whose records you can edit.** Any uploaded entity works. One way: upload a CSV whose column holds `{"a":1}`-style values and map it to a JSON column definition.
- [ ] **An entity whose curated view can take a SQL filter.** The org's plan must include SQL filters (Views → New view → Advanced filter).
- [ ] **A portal answer containing a fenced code block.** Ask a portal: "Show me a SQL query that counts rows by region, in a code block".

### Reset between runs

- [ ] Don't save the connector, view or record edits made in §2–§6. Close each dialog with Cancel.
  - If one was saved, delete it, or label it "Smoke 1220" and delete it after the run.

## §1 — Highlighting leaves the first load

1. On the dashboard:
   - [ ] Open DevTools → Network, tick **Disable cache**, and reload the dashboard.
   - [ ] **Expected:** no request whose name contains `highlight.loader`, `highlight.js`, `prettier` or `sql-formatter`.
2. In a portal answer:
   - [ ] Open the portal answer from Fixtures.
   - [ ] **Expected:** the code block renders, and a `highlight.loader` request appears in the Network panel.
   - [ ] **Expected:** the block's tokens are coloured (keywords differ from plain text). The block keeps its copy button, and its box doesn't change size when the colours arrive.
3. On a job's detail page:
   - [ ] Open a job's detail page that shows JSON (Jobs → any completed sync).
   - [ ] **Expected:** its JSON is highlighted.
4. The bundle check — backend:
   - [ ] Run `npm run build && npm run lint:web-bundle`.
   - [ ] **Expected:** "initial load within budget", with a total near 336,152 B and no "puts highlightjs in the initial load" error.

## §2 — GraphQL query and variables

Start from Connectors → Connect an API, then add an endpoint with method **GraphQL**. The URL can be any public GraphQL API, e.g. `https://countries.trevorblades.com/graphql`.

1. Variables (JSON):
   - [ ] Paste `{"first":50,"after":"{{cursor}}"}` into **Variables (JSON)** and press its **Format** button.
   - [ ] **Expected:** the text reads `{`, `  "first": 50,`, `  "after": "{{cursor}}"`, `}` (2-space indent, placeholder unchanged), and it's highlighted.
   - [ ] Press Ctrl/Cmd+Z in the field. **Expected:** the one-line text is back.
   - [ ] With the caret in the field, press **Shift+Alt+F** (Shift+Option+F on a Mac). **Expected:** it formats again.
2. Query:
   - [ ] Paste into **Query**: `query { # all countries` + newline + ` countries { code name } }`, then press its Format.
   - [ ] **Expected:** a multi-line, indented query with the line `# all countries` kept.
   - [ ] Before and after Format, press **Preview**. **Expected:** the same records both times.
3. Chips:
   - [ ] Click the `$after` chip under Query, then press Ctrl/Cmd+Z. **Expected:** the inserted `$after` is removed.
4. Buttons and Copy:
   - [ ] **Expected:** Format and Copy are small icon buttons over Query's top-right corner, adding no height to the field. Hovering Format shows "Format (Shift+Alt+F)".
   - [ ] Click Query's **Copy**, then paste into Variables. **Expected:** the query's text is pasted, and the button reads "Copied" for a moment.
5. Tab:
   - [ ] Tab from Query. **Expected:** focus moves to Query's Format button, then its Copy button, then on to the next control.
   - [ ] Shift+Tab. **Expected:** focus comes back to Query.
   - [ ] Repeat for Variables.

## §3 — POST body template

- [ ] Add an endpoint with method **POST**, and paste `{"page":{{pageNumber}},"size":50}` into the body template. Press **Format**.
- [ ] **Expected:** `{`, `  "page": {{pageNumber}},`, `  "size": 50`, `}`, with `{{pageNumber}}` still unquoted.
- [ ] **Expected:** the field is highlighted, and it grows with its content rather than scrolling inside itself.

## §4 — Transform expression (JSONata)

- [ ] On the same endpoint, type `/* one per country */ data.countries.{ "code": code, "upper": $uppercase(name) }` into **Transform expression**.
- [ ] **Expected:** the comment, the strings and `$uppercase` are coloured, and the field's corner has a Copy button but **no** Format button.
- [ ] **Expected:** Preview still runs the transform.

## §5 — SQL filter (curated views)

1. Formatting:
   - [ ] Open the view editor for the Fixtures entity, choose the advanced (SQL) filter, and enter `(amount > 100 or amount < 0) and name ilike '%a  b%'`, using your entity's real column names.
   - [ ] Press **Run preview** and note the row count.
   - [ ] Press **Format**.
   - [ ] **Expected:** the condition is laid out over lines, with `'%a  b%'` unchanged (two spaces).
   - [ ] Press **Run preview** again. **Expected:** the same row count and the same rows.
   - [ ] Press Ctrl/Cmd+Z. **Expected:** the one-line filter is back.
2. Read-only filter — manual:
   - [ ] On an org whose plan no longer includes SQL filters, open a view that has one.
   - [ ] **Expected:** the filter shows highlighted and read-only, with Copy but no Format button.

## §6 — Record JSON values

- [ ] Open the Fixtures entity → a record → Edit. Replace its JSON value with `{"a":1,"b":[2,3],"big":12345678901234567890}`.
- [ ] Click into another field (blur). **Expected:** the text is unchanged (blur only validates, #757).
- [ ] Press the JSON field's **Format**.
- [ ] **Expected:** the JSON is laid out over lines, with `12345678901234567890` unchanged (not rounded).
- [ ] Cancel the dialog.
- [ ] On the record's details page (Fields). **Expected:** its JSON and array values are highlighted like other code blocks, each with a copy button.

## §7 — Errors and edge cases

1. Invalid JSON:
   - [ ] In Variables (JSON), enter the four lines `{`, `  "a": 1`, `  "b": 2`, `}` (a comma is missing) and press Format.
   - [ ] **Expected:** the text is unchanged, and "Can't format: the JSON isn't valid at line 3, column 3." shows under the field, below the helper text. The field isn't marked invalid by it.
   - [ ] Type a character. **Expected:** the message clears.
2. Invalid query:
   - [ ] In Query, enter `query {` + newline + `  countries {` + newline + `}` and press Format.
   - [ ] **Expected:** "Can't format: the query isn't valid at line 3, column …", with the text unchanged.
3. Large values:
   - [ ] Paste a JSON value of about 60,000 characters into a record's JSON field — manual, for the responsiveness judgment.
   - [ ] **Expected:** it shows as plain (uncoloured) text, and typing stays responsive.
   - [ ] Press Format on it. **Expected:** it lays out at once and the page stays responsive. Under the field: "Formatted. Ctrl+Z can't undo a format this large." with **Undo format**, which restores the original text.
   - [ ] Paste over 200,000 characters and press Format. **Expected:** "Too large to format (over 200,000 characters)."
4. Formatter fails to load:
   - [ ] In DevTools, set Network to **Offline** and press Format on a GraphQL query, on a fresh page load where no Format has run yet.
   - [ ] **Expected:** "Couldn't load the formatter. Try again.", with the text unchanged.
   - [ ] Go back online and press Format. **Expected:** it formats.
5. Typing during a slow format — manual:
   - [ ] With Network throttled to **Slow 3G**, reload. Press Format on a GraphQL query and type a character at once.
   - [ ] **Expected:** the typed character stays, and "The text changed while formatting. Press Format again." shows. The query isn't half-formatted.

## §8 — Browsers, themes and assistive technology

1. Undo in Firefox — manual:
   - [ ] Repeat §2's Format + Ctrl+Z, and the chip + Ctrl+Z.
   - [ ] **Expected:** undo restores the text each time.
2. Undo in Safari — manual:
   - [ ] Repeat §2's Format + Cmd+Z.
   - [ ] **Expected:** undo restores the text.
3. Dark theme — manual:
   - [ ] Switch to the dark theme and look at a highlighted GraphQL query, a JSONata transform, a SQL filter and a format failure message.
   - [ ] **Expected:** every token and the message are readable, and the Format button is visible.
4. Screen reader — manual:
   - [ ] With VoiceOver or NVDA, press Format on invalid JSON.
   - [ ] **Expected:** the reason is announced once, focus stays in the field, and the field's own error (if any) is still read as its description.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
