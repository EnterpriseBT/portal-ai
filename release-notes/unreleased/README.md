# Unreleased release notes

Every PR that changes shipped source adds one file here (#1128). At release, `npm run release-notes:compile -- --version vX.Y.Z` turns them into that version's notes, which users read in **Help → Version history** and in the "Version X has new release notes" notice. The compile step then deletes the files.

## The file

`release-notes/unreleased/<issue>-<slug>.md`, for example `1128-version-history.md`:

```md
---
kind: feature
---
You can now see what changed in each version under Help → Version history.
```

`kind` is one of:

| kind | Use it when | Compiled under |
|---|---|---|
| `feature` | Users can do something new | New features |
| `update` | Something users already use works or looks different | Updates |
| `fix` | Something that was broken for users now works | Bug fixes |
| `none` | Nothing changes for users: a refactor, tests, tooling, internal API | Not compiled |

A PR may add more than one file. A `none` file may be empty, or say why in a line for reviewers.

## Writing the note

Write for the person using the app, not for a contributor:

- **One paragraph of plain text,** up to 300 characters. Don't use Markdown.
- **Say what changed for them.** Use the names they see in the app ("stations", "Help"), not the code's names.
- **No internal detail.** The check rejects issue or PR numbers, file paths, backticks, URLs and Markdown links.
- **No role names (#711).** Say what access is needed instead: "people who can edit the station", not "admins".
- **No customer or org names.** The release-prep PR's review checks this, since a pattern can't.

## What enforces it

`npm run lint:release-notes`, a step in the `Unit Tests` check, diffs the branch against its merge base with `main`. It fails when non-test source under `apps/web/src`, `apps/api/src`, `packages/core/src` or `packages/spreadsheet-parsing/src` changed and the branch added no file here (editing, renaming or copying another PR's note doesn't count). It also validates every file here.

At release, `deploy-prod` refuses a tag that still has non-`none` files here, because it means the release-prep PR wasn't merged before the tag. See `docs/PROD_DEPLOY.runbook.md`.
