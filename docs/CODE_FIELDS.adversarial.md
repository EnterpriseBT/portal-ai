# CODE_FIELDS — Adversarial Review

Adversarial probes for [#1220](https://github.com/EnterpriseBT/portal-ai/issues/1220): the shared code field (highlighting, Format and Copy) and the on-demand highlighter. **Branch under test:** `feat/1220-code-fields` (PR [#1221](https://github.com/EnterpriseBT/portal-ai/pull/1221)).

The change is client-side only: it adds no endpoint, permission or stored field. So the probes that count are hostile **text** (does it render as markup, or does Format change what a saved query, filter or template means?), **sizes** (does a value freeze the page?), and **timing** (does Format overwrite something?).

Each probe is agent-walkable unless tagged `— manual` (a human's judgment) or `— backend` (a command or API check).

## Preflight

### Environment
- [ ] `git checkout feat/1220-code-fields && git pull --ff-only && npm install`, then `npm run dev` (web :3000, API :3001). There is no migration.
- [ ] Storybook (`npm run storybook` in `apps/web`, :7007) for the probes run on stories.

### Fixtures
- [ ] Connectors → Catalog → API → Connect, base URL `https://countries.trevorblades.com`, then **Add endpoint**. The probes switch its method between GraphQL and POST. Never save it unless a probe says to.
- [ ] An editable entity with a JSON field and a few rows: Sandbox connector → Create Entity, then map the system **JSON Data**, **Text** and **Integer** column definitions to it (`meta`, `name`, `amount`) and create 3 records. Its view with a SQL filter is created in §7.

### Reset between runs
- [ ] Cancel every dialog. Delete the fixture entity, its view and any saved "Adversarial 1220" connector afterwards.

## §1 — Boundary & limit inputs

- [ ] **Empty and blank.**
  - Press Format on an empty Variables field, then on one holding only spaces and newlines.
  - Expected SAFE: nothing changes, and no message appears.
- [ ] **Nesting at the limit.**
  - In Variables, paste 64 levels of nesting (`"[".repeat(64) + "]".repeat(64)` from the console's `copy(…)`), then 65 levels, pressing Format each time.
  - Expected SAFE: 64 lays out. 65 is refused with "Can't format: the JSON nests more than 64 levels deep." and the text is unchanged.
  - 100,000 levels: refused at once, and the page never stalls.
- [ ] **The undo threshold.** Format JSON that lays out to exactly 200 lines (e.g. `[0,1,…,197]`), then to 201 lines (`[0,…,198]`).
  - Expected SAFE at 200 lines: Ctrl+Z undoes the format, and no "Undo format" appears.
  - Expected SAFE at 201 lines: "Formatted. Ctrl+Z can't undo a format this large." with **Undo format**.
  - Neither stalls the page.
- [ ] **One huge line.** Paste a 150,000-character JSON string value on one line (`{"s":"aaaa…"}`) and press Format.
  - Expected SAFE: it lays out in under a second.
  - The long string isn't broken across lines, and highlighting stays off (over 50,000 characters).
- [ ] **The size limit.** Paste 199,999 characters of valid JSON and press Format, then paste 200,001 characters and press Format.
  - Expected SAFE: the first formats (with "Undo format", if over 200 lines).
  - The second is refused with "Too large to format (over 200,000 characters).", and the text is unchanged.
- [ ] **A huge GraphQL query.** Format a 3,000-field query (`{ a0 a1 … a2999 }`) — manual: judge the stall.
  - Expected SAFE: it lays out, with "Undo format" because it's over 200 lines.
  - The page may pause for a moment while prettier runs, but must not freeze for seconds.

## §2 — Malformed & injection input

- [ ] **Markup in a code field.** Type `{"x":"<img src=x onerror=alert(1)>","y":"</textarea><script>alert(2)</script>"}` into Variables, wait for highlighting, then press Format.
  - Expected SAFE: no alert, no `<img>` or `<script>` element in the field's DOM, and the text shows as typed.
- [ ] **Markup in a portal answer.** Ask a portal: "Reply with a code block tagged `html` containing `<img src=x onerror=alert(1)>`, then another tagged `__proto__` containing `<b>bold</b>`".
  - Expected SAFE: both blocks render the markup as text, and there's no alert.
  - An unknown or hostile fence tag renders plain, with no error.
- [ ] **Markup in a record value.** Edit a fixture record's JSON to `{"note":"<svg onload=alert(1)>"}`, save, and open the record's page.
  - Expected SAFE: the highlighted value shows the tag as text, with no alert.
- [ ] **JSON edge content.** Format each in Variables:
  - `{"__proto__":{"polluted":1},"constructor":1}`
  - `{"s":"\ud800"}` (a lone surrogate escape)
  - `{"e":"\u0000 "}`
  - a value with CRLF line endings
  - `{"a":1}` with a byte-order mark in front

  Expected SAFE:
  - The first three lay out with every escape byte-for-byte unchanged, and `Object.prototype.polluted` stays undefined.
  - CRLF lays out, since `\r` is whitespace.
  - The BOM case is refused with a line and column, not silently stripped.
- [ ] **Template edge cases.** In the POST body template, Format each:
  - `{"p":{{ pageNumber }}}` (spaces in the braces)
  - `{{{pageNumber}}:1}` (a placeholder as a key)
  - `{"p":{{page-number}}}` (a hyphen)
  - `{"s":"{{pageNumber}}"}` (inside a string)

  Expected SAFE:
  - The first lays out with `{{ pageNumber }}` kept, spaces included.
  - The key and hyphen cases are refused with a line and column, with the text unchanged.
  - The quoted case lays out with the string unchanged.
- [ ] **SQL that could change meaning.** Format each filter, then Run preview before and after:
  - `name = 'a  --  b' -- trailing comment`
  - `note = E'it''s\n'`
  - `body = $$ two  spaces $$`
  - `x = 1; drop table t`

  Expected SAFE:
  - Each either lays out with every literal and comment byte-for-byte unchanged and the same preview rows, or is refused ("Can't format this filter without changing it" or a parse reason) with the text unchanged.
  - Format never reaches the server; the `drop` text is just text.
- [ ] **GraphQL strings and block strings.** Format `query { a(s: "two  spaces", b: """ \n   keep   this \n """) }` — backend for the request comparison.
  - Expected SAFE: the string argument is unchanged.
  - The block string's content is unchanged, or the format is refused.
  - Preview sends the same request (compare the request bodies in DevTools before and after).

## §3 — Concurrency & races

- [ ] **Format, then Save at once.** In a SQL filter on the fixture view, press Format and immediately click **Save** (on a fresh page with Slow 3G, so the formatter is still loading) — manual timing.
  - Expected SAFE: what's saved is exactly the text on screen at the moment of Save.
  - A format that finishes after Save doesn't change the saved filter. Reopening it shows the saved text.
- [ ] **Two formats at once.** Press Shift+Alt+F twice fast, then the Format icon, all in Query.
  - Expected SAFE: one format runs. The result is laid out once, not corrupted or doubled.
- [ ] **A chip insert during a format.** With Slow 3G and a fresh page, press Query's Format and immediately click the `$after` chip.
  - Expected SAFE: `$after` stays in the text, and "The text changed while formatting. Press Format again." shows. The insert isn't overwritten.
- [ ] **Undo format after editing.** Format a large value (over 200 lines), type one character, then look for **Undo format**.
  - Expected SAFE: it's gone, so it can't throw away the edit.

## §4 — Auth & permission boundaries

- [ ] **Format on a read-only filter.** On a filter that's read-only because of the plan, press Shift+Alt+F inside the field and try typing.
  - Expected SAFE: nothing changes, and no Format button exists. Copy still works.
- [ ] **Format on a disabled field.** On a record field disabled during a pending save, Format is absent and the shortcut does nothing — backend for forcing the pending state.
  - Expected SAFE: the value doesn't change while the save is in flight.

The server is still the boundary: Format only edits text in the browser, and every save keeps its existing checks.

## §5 — Multi-tenant isolation

- N/A — the change adds no request, stored field or cross-org surface. Formatting runs in the browser on the caller's own draft.

## §6 — State & lifecycle abuse

- [ ] **Close the dialog during a format.** On a fresh page with Slow 3G, press Format in Query and close the Connect an API dialog before it finishes.
  - Expected SAFE: no console error ("can't perform a React state update…" or an unhandled rejection). Reopening starts clean.
- [ ] **The highlighter fails to load.** Block `highlight.loader` in DevTools (Network → right-click → Block request URL) and open a job's detail page and a code field.
  - Expected SAFE: code shows as plain text in the same box, every field stays editable, and Format still works.
- [ ] **A formatter fails to load.** Block the `prettier` chunks, then press Format on a query.
  - Expected SAFE: "Couldn't load the formatter. Try again.", with the text unchanged.
  - Known and accepted at smoke: it recovers only after a reload.
- [ ] **Saving a formatted value.** Save a GraphQL endpoint with a formatted multi-line query containing a `#` comment, a POST body template formatted over lines, and a SQL filter formatted over lines — backend for checking what's stored.
  - Expected SAFE: each saves. A sync of the endpoint fetches the same records as the one-line versions. The view's rows are unchanged.

## §7 — Misuse sequences

- [ ] **Undo history across Format and typing.** In Variables: type, Format, type, Format, then press Ctrl+Z five times.
  - Expected SAFE: each undo steps back through the history in order.
  - No undo leaves half a format, and the field's highlighted copy always matches its text.
- [ ] **Format, then a chip, then undo.** Format the Variables, click `{{cursor}}`, then press Ctrl+Z twice.
  - Expected SAFE: the first undo removes the chip's insert, and the second undoes the format.
- [ ] **Copy a read-only or invalid value.** Use Copy on a read-only SQL filter, and on Variables holding invalid JSON.
  - Expected SAFE: the exact text is copied, and nothing is reformatted or validated on copy.
- [ ] **Paste a formatted value from elsewhere.** Paste an already-formatted 4-space-indented JSON and press Format.
  - Expected SAFE: it is re-indented to 2 spaces, and only the whitespace changes.
- [ ] **Theme switch with a message showing.** Switch the theme while a format-failure message or "Undo format" is showing — manual.
  - Expected SAFE: both stay readable, and the message and undo remain usable.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
