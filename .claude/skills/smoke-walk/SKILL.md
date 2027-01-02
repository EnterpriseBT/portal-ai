---
name: smoke-walk
description: Walk a ticket's tagged verification checklist — a smoke walkthrough (.smoke.md) or an adversarial probe list (.adversarial.md) — in a real browser and produce a reviewable evidence report. Drives the running dev stack via the Playwright MCP server (reusing the e2e auth fixture + seeded org), captures a screenshot and observed value per step, and classifies each step verified / mismatch / could-not-automate. It NEVER edits the .smoke.md / .adversarial.md or checks a box — the human reviews the evidence and confirms. Invoke as /smoke-walk <issue-number | path-to-checklist-doc>.
---

# /smoke-walk — walk a smoke checklist in the browser and report evidence

You are the **execution** counterpart to `/smoke` and `/adversarial-review`. Those skills scaffold a tagged checklist — an acceptance walkthrough (`docs/<SLUG>.smoke.md`) or an adversarial probe list (`docs/<SLUG>.adversarial.md`); `/smoke-walk` drives a real browser through **either** against the running dev stack and produces a **per-step evidence report** a human then reviews. This is the agent-driven half of the merge gate (`CLAUDE.md` → "The merge gate"): automatable steps get an evidence walk, the human accepts or denies that evidence and confirms.

**You never check a box in the `.smoke.md` / `.adversarial.md`, never edit it, and never merge.** The report is evidence for a human decision, not the decision. A pre-checked box — or a step reported `verified` you did not actually observe — forges the gate.

## Prerequisites

This skill drives the browser through the **Playwright MCP** server (`mcp__playwright__*` tools, wired in repo-root `.mcp.json`). It depends on the `@portalai/e2e` harness (#304):

- this checkout's own dev stack is running (`:3000`/`:3001` in the main checkout, its slot's ports in a worktree: `docs/LOCAL_DEVELOPMENT.md` → "Worktree stacks"), ideally as `npm run dev:agent`, which also writes its output to a log (`node scripts/worktree-stack.mjs log-path` names it): read the log for startup, restarts and API errors. Turbo builds core before the servers start but doesn't watch it, so a core change made after the stack started needs a core rebuild first;
- a reusable session exists (`packages/e2e/.auth/storageState.json`, from `npm run --workspace @portalai/e2e e2e:auth`);
- the fixture org is seeded (`npm run --workspace @portalai/e2e e2e:seed`).

If the `mcp__playwright__*` tools are not available in this session, stop and tell the user to ensure `.mcp.json` is loaded (the Playwright MCP server is a session-start dependency) — do not fall back to reasoning about the UI from source, which is exactly what this skill exists to replace.

## Arguments

Invoked as `/smoke-walk <issue-number | path-to-checklist-doc>`.

- A **number** → resolve `docs/<SLUG>.smoke.md` for that issue's branch (derive `<SLUG>` the same way `/smoke` does).
- A **path** → walk whatever tagged checklist it points at — `docs/<SLUG>.smoke.md` **or** `docs/<SLUG>.adversarial.md` (the adversarial phase is walked by path).
- If you can't resolve exactly one checklist doc, ask once and stop.

## Steps

### 1. Locate and parse the smoke doc

Read the target checklist (`docs/<SLUG>.smoke.md` or `docs/<SLUG>.adversarial.md`). Extract its `## Preflight` items and each `§` section's checkbox steps in order. Note any step tagged `— manual` (human-only) or `— backend` (a non-browser API/CLI/DB probe from an adversarial doc): those are declared non-automatable up front — you will report them `could-not-automate` without attempting them in the browser.

### 2. Preflight — fail loudly, never silently pass

Before walking any step, confirm the environment. Each check has an exact remediation and, if it fails, you **stop the walk** and report the preflight failure (a walk against a broken environment produces fiction, not evidence):

- **Right stack** — run `npm run -s worktree:check` in the checkout whose branch you are walking. If it fails, report its message (it names what is down, or the other checkout serving these ports) and stop: evidence from another branch's stack is worthless. On success it prints the web URL; use that URL, never a hard-coded port, for the whole walk.
- **Stack reachable** — `mcp__playwright__browser_navigate` to that URL. If it errors: report `app not reachable at <URL>` and stop.
- **Authenticated** — the navigation lands on an authed view, not the login screen. The Playwright server loads a sign-in only when it starts, from the folder the session started in, so a worktree's stack usually lands on login the first time (#1523). If it does and this checkout has `packages/e2e/.auth/storageState.json`, **load that sign-in into the running browser** and navigate again. Run this with `mcp__playwright__browser_run_code_unsafe`, with `<STATE>` the absolute path of that file and `<WEB>` the URL `worktree:check` printed:

  ```js
  async (page) => {
    const file = '<STATE>';
    await page.goto('<WEB>/__checkout');
    // The code runs without file access, but setInputFiles reads the file server-side.
    // The page reads it from a file input: no network request, so no network capture can hold it.
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = '__walk_signin'; i.style.display = 'none'; document.body.appendChild(i); });
    await page.setInputFiles('#__walk_signin', file);
    const state = await page.evaluate(async () => { const i = document.getElementById('__walk_signin'); const t = await i.files[0].text(); i.remove(); return JSON.parse(t); });
    await page.context().addCookies(state.cookies || []);
    for (const o of state.origins || []) {
      if (!page.url().startsWith(o.origin)) await page.goto(o.origin + '/__checkout');
      await page.evaluate((items) => { for (const { name, value } of items) localStorage.setItem(name, value); }, o.localStorage || []);
    }
    await page.goto('<WEB>/');
    return { cookies: (state.cookies || []).length, origins: (state.origins || []).map((o) => o.origin) };
  }
  ```

  Return only those counts and origins: never the file's contents, which are credentials. If the checkout has no sign-in file, or it still lands on login after loading it (expired): report `not authenticated — run npm run worktree:up -- --e2e in this checkout (npm run --workspace @portalai/e2e e2e:auth in the main checkout)` and stop.
- **Fixture present** — the seeded `e2e-fixture` org is reachable (switch into it if the walk needs it). If absent: report `fixture org missing — run npm run --workspace @portalai/e2e e2e:seed` and stop.

Record the preflight outcome (`stack ✓ · auth ✓ · fixture ✓`) at the top of the report.

### 3. Walk each step — drive, observe, classify

For each checkbox step, in document order:

1. **Drive** the action described using the `mcp__playwright__*` tools — navigate, click, type, select, etc. Use the exact prompts/inputs/values the step names.
2. **Observe** the externally-observable result the step asserts. Read the real value from the page (text, a rendered count, a URL, a disabled state) via a snapshot / DOM read — never assume.
3. **Capture** a screenshot (`mcp__playwright__browser_take_screenshot`) into `packages/e2e/test-results/walk-<SLUG>/` **of the checkout the session started in**, by absolute `filename` (create the folder first). The Playwright server writes only under the session's start folder and its `--output-dir`, so a path into another worktree is refused unless the session started in the main checkout, and a relative name lands in the start folder itself. For steps that assert console/network behavior, also capture `mcp__playwright__browser_console_messages` / `mcp__playwright__browser_network_requests`.
4. **Classify** the step (see rules below).

Do not stop the walk on a single step's `mismatch` — record it and continue, so the report covers the whole checklist. Only a **preflight** failure or a genuinely blocked navigation (can't proceed further) halts the walk; say so in the report.

### 4. Write the evidence report

Write to `packages/e2e/test-results/<walk>-<SLUG>.md` (git-ignored) in the checkout the session started in, beside the screenshots — `smoke-walk-<SLUG>.md` for a `.smoke.md`, `adversarial-walk-<SLUG>.md` for a `.adversarial.md` — **and** summarize in your reply. Never touch the source `.smoke.md` / `.adversarial.md`. Format:

```markdown
# <Smoke|Adversarial> walk — <SLUG> (#<N>)  ·  agent evidence, NOT a merge confirmation

Preflight: stack ✓ · auth ✓ · fixture ✓
Branch: <branch> · walked: <count> steps

## §1 — <section name>
- <step text> → **verified** · observed: <the real value read> · shot: test-results/…/s1.png
- <step text> → **mismatch** · expected: <X> · observed: <Y> · shot: …/s2.png
- <step text> → **could-not-automate: <reason>** · (human must walk)

## §2 — <…>
…

## Summary
N verified · M could-not-automate · K mismatch
<one line naming any mismatch a human should look at first>
```

### 5. Hand off — the human decides

Stop. Tell the user: the report path, the summary counts, and that **they** review the evidence and check the `.smoke.md` boxes — the walk informs the gate, it is not the gate. If there were mismatches, name them first; a mismatch goes through the smoke doc's bug-filing template, not an ad-hoc fix here.

## Classification rules

- **verified** — you drove the step and read a real observed value that matches the expected result. A `verified` step **must** carry an observed value in the report; "looks right" is not an observation.
- **mismatch** — you drove the step and the observed value contradicts the expected result. Record both values. Never silently pass it.
- **could-not-automate: `<reason>`** — the step is inherently outside a browser-only walk. Report it, never guess at it, and **never** upgrade it to `verified`. Typical reasons: a third-party redirect (Auth0/Google/Stripe hosted pages beyond the app), a payment flow, a real vendor account/webhook, visual/aesthetic judgment, an email/SMS round-trip, anything the step tagged `— manual`, or an adversarial probe tagged `— backend` (an API/CLI/DB check outside a browser walk — `/smoke-walk` stays in the browser; those probes are walked separately and recorded in the `.adversarial.md` Findings).

When in doubt between `verified` and `could-not-automate`, choose `could-not-automate` — a false `verified` is the one outcome that corrupts the gate.

## Hard rules

- **You never check a box, never edit the `.smoke.md` / `.adversarial.md`, never merge.** The human confirms.
- **Never report `verified` for a step you did not actually observe** — down stack, blocked navigation, or an unread value all mean `could-not-automate`/`mismatch`, not `verified`.
- **Evidence is concrete** — every step row carries a screenshot path and (for `verified`/`mismatch`) the observed value.
- **The report lives under `packages/e2e/test-results/`** (git-ignored) — it is a working artifact, not a committed doc.

## What this skill is not

- It is not `/smoke` or `/adversarial-review` — those scaffold the checklists; this executes them. Run `/smoke <N>` (or `/adversarial-review <N>`) first if there is no checklist doc.
- It is not a merge step — it produces evidence; green CI **and** the human's confirmation (informed by this evidence) remain the gate.
- It is not a test runner — it drives the real app through the browser, it does not run jest/Playwright specs (those are a deferred, separate tier).
