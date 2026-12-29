# Settings duplicate React key — Condensed design (#1457)

**Issue:** [EnterpriseBT/portal-ai#1457](https://github.com/EnterpriseBT/portal-ai/issues/1457) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `/settings` logs `Encountered two children with the same key, "0"` in development once the Organization tab renders. No visible fault, but it buries new warnings on the page, and React doesn't promise what happens to children that share a key (it may duplicate or drop one), and these keys change each time a dialog opens. Came in with #1412 (second counter); not yet in a production release.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Rename counter | `apps/web/src/views/Settings.view.tsx:228` (`renameDialogKey`, #937/#907) | `useState(0)`, bumped in `openRenameDialog` so the dialog starts from the current name |
| Time zone counter | `Settings.view.tsx:252` (`timezoneDialogKey`, #1407) | `useState(0)`, bumped in `openTimezoneDialog`, same reason |
| The siblings | `Settings.view.tsx:583–599` | `<RenameOrganizationDialogUI key={renameDialogKey}>` and `<EditOrganizationTimezoneDialog key={timezoneDialogKey}>` are children of one `Stack` |

Both counters start at 0, so the keys collide on first render, and again whenever the two counts are level (open each dialog once → both 1).

## Decision — namespace the keys

Options: (a) prefix each key with its dialog's name; (b) one shared counter for both dialogs; (c) remount on the `open` flag instead of a counter.

**Decision: (a)** — `` key={`rename-${renameDialogKey}`} `` and `` key={`timezone-${timezoneDialogKey}`} ``. The keys can never meet whatever the counts, and the reset-on-open is untouched. (b) couples two unrelated dialogs and remounts the closed one on every opening; (c) was rejected in the view's own comment (`Settings.view.tsx:225–227`): keying on `open` remounts on close and cuts the exit transition.

## Sweep — other bare-counter keys

Searched `apps/web/src` and `packages/core/src` for `key={…Key}` and for `[…Key, set…Key] = useState(` counters.

| Site | Verdict |
|---|---|
| `apps/web/src/views/Toolpacks.view.tsx:496` — `<RegisterToolpackDialogUI key={registerDialogKey}>` | **Left as is.** It is the only keyed child among its siblings (`EditToolpackDialogUI`, `SigningSecretRevealDialogUI`, `DeleteToolpackDialogUI` carry no key), and React keeps explicit and positional keys apart, so it can't collide. Prefixing it would be churn with no fault behind it. |
| `apps/web/src/modules/D3Widget/D3Widget.component.tsx:205, 475` — `key={frameKey}` | Not a counter: `"base"` or `` `delivery-${lastUpdatedAt}` `` (`:359`), and each use is the only child in its slot. |
| `use-table-selection.util.ts`, `use-handle-pages.util.ts`, core `DataTableBlock.tsx` | `…Key` state used for change detection, never as a React `key`. |

No other view needed a change.

## Plan — one slice

- Edit: `apps/web/src/views/Settings.view.tsx` — the two prefixed keys above.
- Test: `apps/web/src/__tests__/SettingsRename.test.tsx` (it already renders the Organization tab with the SDK stubbed) gains `describe("… Organization dialog keys (#1457)")`:
  - spies on `console.error`, renders the tab, asserts no "two children with the same key" call; then opens Rename, cancels, opens Change time zone (counters now level) and asserts again. Fails on the old code (the "0" warning, twice), passes after.
  - reset-on-open still holds: type a draft into Rename, cancel, reopen → the field shows the saved name.
- Checks: web `test:unit -- --testPathPattern SettingsRename`, `type-check`, `lint`; root `lint:release-notes`, `lint:unused`.
- Release note `release-notes/unreleased/1457-settings-duplicate-key.md`: `kind: none` — the warning shows only in a development build's console, and nothing a user sees changes.

## Smoke (manual, against your dev stack)

1. Run the web app in development, open the browser console, clear it, and go to `/settings` → Organization tab as a user with `org.write`. No `Encountered two children with the same key` warning.
2. Click **Rename**, type a draft, **Cancel**; click **Rename** again → the field shows the saved name, not the draft. Still no warning.
3. Click **Change time zone**, pick a different zone without saving, **Cancel**; reopen → it starts from the saved zone. Still no warning (both counters are now level, which used to collide again).
4. Rename the org and change its time zone for real → both save, toast and close as before.

## Out of scope

- A lint rule against sibling counter keys: one occurrence, found by a console warning; not worth a custom rule.
- `Toolpacks.view.tsx`'s register-dialog key (see the sweep).
