# maid-skill — Smoke Suite

Smoke test for [#1451](https://github.com/EnterpriseBT/portal-ai/issues/1451), PR 1 of 2: the unused-code check, the comment-only check, the `/maid` skill, and the removal of unused code, dependencies and assets. **Branch under test:** `feat/1451-maid-skill` (PR [#1454](https://github.com/EnterpriseBT/portal-ai/pull/1454)).

Nothing should look or behave differently in the app. §1–§3 test the new tools; §4–§5 look for anything the cleanup broke.

Tags: `— backend` is a terminal step, `— manual` needs a person, and untagged steps can be walked in a browser by `/smoke-walk`. Sections are independent after Preflight, but §1–§3 change files the dev server watches, so run them before or after §4, not during.

## Preflight

### Environment

- [ ] `git checkout feat/1451-maid-skill && git pull --ff-only`, and `git status --short` prints nothing
- [ ] `npm install` (dependencies were removed), then `npx --no-install turbo run build --filter='./packages/*'`. No migration
- [ ] `npm run dev` boots cleanly (API :3001, web :3000, site :3002)

### Fixtures

- [ ] An org you own with a station that has at least one entity with records, and a small CSV to upload. The e2e org works

### Sandbox for §1–§3

The check compares with `origin/main`, which has no baseline until this PR merges. This makes your local copy of that ref point at the branch, as it will after the merge. It pushes nothing. An editor that fetches automatically can undo it; if a step gives an odd result, run the second line again.

- [ ] Create it:

  ```bash
  git switch -c smoke/1451-sandbox
  git update-ref refs/remotes/origin/main HEAD
  ```

### Reset

- [ ] After each step in §1 and §2: `git restore . && git status --short` prints nothing (delete any file the step created)
- [ ] When §1–§3 are done:

  ```bash
  git switch feat/1451-maid-skill
  git branch -D smoke/1451-sandbox
  git fetch origin
  ```

## §1 — The unused-code check

`T=apps/web/src/utils/api.util.ts`. Each step ends with `npm run lint:unused; echo $?`.

- [ ] Clean tree: `30 fixture(s) passed`, `unused code: nothing new`, exit 0. That also shows the indirect uses (ECS scripts, migrations, stories, routes, hooks) aren't reported — backend
- [ ] `echo 'export const smokeUnused = 1;' >> $T`: exit 1, naming `smokeUnused` with its file and line, followed by how to fix it — backend
- [ ] `printf '/** @keep smoke test */\nexport const smokeUnused = 1;\n' >> $T`: exit 0 — backend
- [ ] `printf '/** @keep */\nexport const smokeUnused = 1;\n' >> $T`: exit 1, `[rule 3] … @keep has no reason` — backend
- [ ] `echo 'console.log(1);' > apps/web/src/utils/smoke-unused.util.ts`: exit 1, `Unused files (1)` naming it. Delete the file — backend
- [ ] Add `"left-pad": "1.3.0"` to `dependencies` in `apps/web/package.json` (don't install): exit 1, `Unused dependencies (1)`, `left-pad` — backend
- [ ] `echo '{ broken' > knip.jsonc`: exit 1, `knip.jsonc is not valid JSONC` — backend
- [ ] **The baseline can't grow.** Add the `smokeUnused` export again, and put this in `.knip-suppressions.json`: exit 1, `[rule 2] … smokeUnused is new. The baseline only shrinks` — backend

  ```json
  {"version":1,"suppressions":{"apps/web/src/utils/api.util.ts":{"exports":{"smokeUnused":{"reason":"smoke"}}}}}
  ```

- [ ] **A stale entry fails.** Keep that baseline but `git restore $T`: exit 1, `1 suppression no longer applies`. Then `git restore .knip-suppressions.json`: exit 0 — backend
- [ ] On the PR's latest **Static Checks** run, the `Unused code` step ran after `Build` and passed

## §2 — The comment-only check

For each step, edit, `git commit -am smoke`, run `npm run check:comments-only; echo $?`, then `git reset --hard HEAD~1`. **Only on the sandbox branch.**

- [ ] Delete one ordinary `//` comment line from `apps/web/src/utils/api.util.ts`: `1 file(s) since HEAD~1, code unchanged`, exit 0 — backend
- [ ] `echo 'void 0;' >> apps/web/src/utils/api.util.ts`: exit 1, `[rule 1] … the code changed here, not only comments` — backend
- [ ] Delete an `eslint-disable-next-line` comment from `apps/web/src/components/BulkJobProgressBlock.component.tsx` (commit with `--no-verify` if the hook objects): exit 1, `[rule 2] … a comment that a tool reads changed` — backend

No comment-only commits ship in this PR. "Every comment commit passes" is checked on PR 2.

## §3 — `/maid`

- [ ] On the sandbox branch, append this to `apps/web/src/utils/api.util.ts`, leave it uncommitted, and run `/maid` — manual

  ```ts
  // Set the smoke value to 1
  export const smokeUnused = 1;
  ```

  - It removes both lines, and cites a search for the name as evidence
  - `git status --short` shows no other file changed, and nothing is committed
  - The report has **Removed** and **Left alone** parts
- [ ] Run `/maid` again on the clean sandbox: it says there is nothing to do and edits nothing — manual
- [ ] Run `/maid sweep` with an uncommitted edit in the tree: it stops, and creates no branch or PR — manual
- [ ] `/maid` on `main` refuses. Only testable after the merge, when `main` has the skill — manual, after merge
- [ ] A real `/maid sweep` opens one draft PR within 400 lines and 25 files, and a second run opens nothing while that PR is open. Also needs the merge: a sweep branches off `main`, which doesn't have the check yet — manual, after merge

## §4 — The app still works

Watch the browser console throughout: no new errors, and no 404 for a font or script.

- [ ] Signed in, `/` renders. Then `/stations`, `/connectors`, `/entities`, `/entity-groups`, `/views`, `/jobs`, `/tags`, `/column-definitions`, `/toolpacks`, `/portal-results`, `/settings` and `/help` each render their content, not an error page
- [ ] `/no-such-page` shows the not-found page
- [ ] As a member without page access (the e2e `member` fixture), a page they can't view shows the refusal in place, with no content behind it
- [ ] Fonts: on `/`, `document.fonts.check('16px "Exo 2"')` is `true`, `(await document.fonts.load('italic 16px "Exo 2"')).length` is at least 1 (nothing on `/` is italic, so the browser fetches that file only when asked), and `getComputedStyle(document.body).fontFamily` starts with Exo 2
- [ ] Text looks right in both themes, italics included — manual
- [ ] Upload a small CSV through the file connector, reach the region editor, draw or accept a region, and finish: a connector and its entity's records appear. The editor's utilities lost exports
- [ ] Open the REST API connector workflow and go one step in: the form renders, Next stays disabled while a required field is empty, and a malformed URL shows "Must be a valid URL"
- [ ] The Google Sheets and Microsoft Excel connector cards open their workflow's first step
- [ ] Listing and choosing a workbook in either works with a real account — manual
- [ ] In a portal, ask **"Show the first 10 records of `<entity>` as a table"**: a table block renders. Then **"Chart those by `<column>`"**: a chart block renders
- [ ] In a portal, ask for a code sample and a link in the answer: both render as formatted Markdown
- [ ] `/settings` → the access area lists roles or policies, and its create dialog opens and cancels
- [ ] http://localhost:3002 and its use-case pages render in the same fonts

## §5 — Builds, images and tools

- [ ] All CI checks on the PR's latest commit are green
- [ ] `npm run build` succeeds, including the API, web and site — backend
- [ ] The API and web images build (each app's `Dockerfile`), and the containers start: `GET /api/health` returns 200 and the web image serves the login page — backend
- [ ] After a build, `npx portalops --help` and `npx portalai org list --env local --json` work as before — backend
- [ ] Both Storybooks open (`npm run storybook`, :7006 and :7007), with no missing-story error in the sidebar

## §6 — The record

- [ ] The PR body lists what was removed, including code only tests used, and you agree with that list — manual
- [ ] The PR body says the duplicate groups come in PR 2, and the issue links both PRs — manual
- [ ] `.knip-suppressions.json` holds no entries, so every starting finding was removed or kept with a reason beside it — backend
- [ ] The PR's `## Merge gate` has five rows, none of them for `/maid`
- [ ] The PR links #1451 with `Refs`, and its Development panel lists no issue, so the merge leaves #1451 open

## Sign-off

- [ ] Every section above verified, or its "after merge" steps noted as owed
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
