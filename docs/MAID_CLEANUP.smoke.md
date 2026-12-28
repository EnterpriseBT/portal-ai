# maid-cleanup — Smoke Suite

Smoke test for [#1451](https://github.com/EnterpriseBT/portal-ai/issues/1451), PR 2 of 2: comments, guidance, dead code and six merged groups of duplicate code. **Branch under test:** `chore/1451-cleanup` (PR [#1460](https://github.com/EnterpriseBT/portal-ai/pull/1460)). PR 1's record is `docs/MAID_SKILL.smoke.md`.

Nothing should look or behave differently in the app. §1–§4 exercise the merged code, §5 looks for anything else that broke, §6–§7 check the cleanup itself.

Tags: `— backend` is a terminal step, `— manual` needs a person, and untagged steps can be walked in a browser by `/smoke-walk`. Sections are independent after Preflight.

## Preflight

### Environment

- [ ] `git checkout chore/1451-cleanup && git pull --ff-only`, and `git status --short` prints nothing
- [ ] `npm install`, then `npx --no-install turbo run build --filter='./packages/*'` (core and the parser changed). No migration
- [ ] `npm run dev` boots cleanly (API :3001, web :3000), and `npm run storybook --workspace=packages/core` serves :7006

### Fixtures

- [ ] An org you own; the e2e fixture org works. It needs a station with an entity that has records
- [ ] Throwaway objects, each named `smoke-1451 …`: a column definition no mapping uses, an entity group with one member, a portal, and a pinned chart
- [ ] A public JSON endpoint: `https://jsonplaceholder.typicode.com`, path `/users` (10 records). The machine needs outbound internet

### Reset

- [ ] Delete everything named `smoke-1451 …`. Nothing else is written

## §1 — Delete dialogs (shared impact list)

Open each dialog, read it, and Cancel unless the step says to delete.

- [ ] Column definition used by at least one mapping (`/column-definitions`): lists `<n> field mappings`, with no line for a zero count, and **Delete** is disabled
- [ ] Column definition `smoke-1451 …` that nothing uses: "No associated data found.", and **Delete** removes it
- [ ] Connector instance that has an entity with records: lists its connector entities, entity records and field mappings, and the counts match the connector's own pages
- [ ] Connector entity with records (`/entities`): lists entity records and field mappings, and the record count matches the entity's page
- [ ] Entity group with one member: "1 group members"
- [ ] The field-mapping delete dialog, which keeps its own list, still opens and names what blocks the delete when the entity has records

## §2 — Rename dialogs (shared form)

Do each step twice: on a portal, and on a pinned result.

- [ ] The title is "Rename Portal" or "Rename Pinned Result", the field holds the current name, and it has focus
- [ ] Clear the name and press **Save**: an error shows under the field and nothing is saved
- [ ] Press **Save** without changing the name: the dialog closes and no PATCH is sent
- [ ] Type `  smoke-1451 renamed  ` and press Enter: the dialog closes and the page shows `smoke-1451 renamed`, still there after a reload
- [ ] The organization's rename dialog (Settings), which keeps its own copy, opens with the current name and cancels

## §3 — Chart and map widgets (shared gate)

- [ ] In a portal, ask **"Chart the records of `<entity>` by `<column>`"**: the chart draws
- [ ] Ask for enough long answers that the chart is well off screen: its place is held by an element with test id `d3-widget-placeholder`, as tall as the chart was, and the page doesn't jump
- [ ] Scroll back: the chart draws again
- [ ] The same three checks for a map (test id `map-widget-placeholder`), with an entity that has locations
- [ ] Reload the portal: both draw again when scrolled to

## §4 — REST connector (shared request code) and column mapping

- [ ] Create a REST API connector named `smoke-1451 rest`, base URL `https://jsonplaceholder.typicode.com`, no auth, endpoint `/users` with the records at the document root: the probe shows columns such as `name` and `email` (the buffered path)
- [ ] Commit and sync it, with no transform and no pagination: the entity has 10 records (the streaming path)
- [ ] Change the endpoint's path to `/no-such-path` and probe: the message contains "Endpoint returned HTTP 404"
- [ ] Sync with that path: the job fails with the same "Endpoint returned HTTP 404", and the 10 records are still there
- [ ] In a new connector, use base URL `http://10.0.0.1.nip.io`, which resolves to a private address: the preview is refused as not public, and no response content is shown. (Not a loopback address: local development allows those on purpose)
- [ ] On the synced entity's page, filter by a text column and sort by a number column: both work, and each column shows its label and format
- [ ] In a portal, ask **"Show the first 10 records of `<that entity>`"**: the same values appear. The headers are the query's own column names, such as `C_NAME`

## §5 — The rest of the app, and Storybook

Watch the browser console throughout: no new errors.

- [ ] `/`, `/stations`, `/connectors`, `/entities`, `/entity-groups`, `/views`, `/jobs`, `/tags`, `/column-definitions`, `/toolpacks`, `/portal-results`, `/settings` and `/help` each render their content
- [ ] The Google Sheets and Microsoft Excel connector cards open their workflow's first step
- [ ] Connecting a real Google or Microsoft account still works, and reconnecting it keeps the same connector — manual
- [ ] Storybook :7006, "InfiniteScrollSelect — paginated browse": opening lists items, scrolling to the end loads more, typing narrows the list and starts again from the top, and picking one shows it. No screen in the app uses this component
- [ ] "MultiInfiniteScrollSelect — paginated browse": the same, and picking two shows two chips; removing a chip removes only that one

## §6 — The cleanup itself

- [ ] Every comment commit changed only comments: for each commit from `git log --format=%h origin/main..HEAD --grep=comments`, except `c90dcb47`, `git diff <commit>~1 <commit>` holds no code. `npm run check:comments-only` compares with HEAD, so check a commit out first to run it on that one — backend
- [ ] `npm run check:comments-only -- --self-test` prints `25 fixture(s) passed` — backend
- [ ] `git grep -nE "FILE_UPLOAD_PARSE_MAX_BYTES|findByTenantAndUpn|hardDeleteByEntityIds" -- apps packages deploy` prints nothing — backend
- [ ] `npm run lint:unused`, `npm run lint:doc-pointers` and `npm run lint:review-chain` pass — backend
- [ ] In `git diff origin/main -- '*.md'`, no rule you rely on was lost or now asks for something different — manual
- [ ] Skim 5 files you know well in the diff: no removed comment held a reason you needed — manual

## §7 — Builds and the record

- [ ] All CI checks on the PR's latest commit are green
- [ ] The API and web images build, and the containers start: `GET /api/health` returns 200 and the web image serves the login page — backend
- [ ] `npx portalops --help` and `npx portalai org list --env local --json` work after a build — backend
- [ ] The PR body lists what was removed and which duplicates were left, and you agree with both lists — manual
- [ ] The PR's `## Merge gate` has five rows, none for `/maid`, and its Development panel lists #1451, so the merge closes it

### Owed after the merge

From PR 1. These need `main`, so they don't block this PR.

- [ ] `/maid` on `main` refuses — manual, after merge
- [ ] `/maid sweep` opens one draft PR within 400 lines and 25 files, and a second run opens nothing while that PR is open — manual, after merge

## Sign-off

- [ ] Every section above verified, or its "after merge" steps noted as owed
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
