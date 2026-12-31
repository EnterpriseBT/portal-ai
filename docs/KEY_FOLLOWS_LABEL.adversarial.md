# KEY_FOLLOWS_LABEL — Adversarial Review

Adversarial probes for [#1481](https://github.com/EnterpriseBT/portal-ai/issues/1481) — keys that follow their label as the user types, in nine create forms, plus sheet-entity keys from `labelToKey`. **Branch under test:** `feat/1481-key-follows-label` (PR not opened yet).

The change is web-only form behaviour over one pure derivation, so the probes target what a user can type and the order they do it in (§1, §2, §7). No API, permission, tenancy or job surface changed (§3–§6 N/A). "Safe" here means: the key shown is valid or empty (never an invalid key sent), a key the user chose is never overwritten, an existing object's key never changes, and the server still refuses what it refused before.

## Preflight

### Environment
- [ ] As `docs/KEY_FOLLOWS_LABEL.smoke.md` → Preflight (core rebuilt, stack up, signed in as the e2e owner in `e2e-fixture`).

### Fixtures
- [ ] The smoke's `smoke_1481` objects exist where a probe edits one (§7 edit probes): the unit `smoke_1481 Desk Seats`, the view `smoke_1481 Café View`.

### Reset between runs
- [ ] Nothing is created except where a probe says Create; delete anything named `smoke_1481 …` after.

## §1 — Boundary & limit inputs

- [ ] Create Entity, label = 120 × `a` (the label limit) — **Key** is exactly 58 × `a`; nothing past 58.
- [ ] Create Entity, label = `smoke_1481 ` + 109 × `x` (120 chars) — **Key** is 58 chars, `smoke_1481_` + 47 × `x`, no trailing `_`.
- [ ] Create Entity, label = 57 × `a` + ` b` — **Key** is 57 × `a` (the cut leaves a trailing `_`, which is trimmed).
- [ ] Create Entity, label = 121 × `a` — the label's own length error shows; the key stays 58 × `a`; Create sends nothing.
- [ ] Create Entity, label = `!!!` — **Key** is empty; Create shows the required error on Key and sends nothing.
- [ ] Create Column Definition, label = `🚀🚀` — **Key** is empty, required error on Create, nothing sent.
- [ ] Add unit, name = `売上` — **Key** is empty, required error on Add, nothing sent.
- [ ] Create Entity, label = `123` — **Key** is `f_123` (never a key starting with a digit).
- [ ] REST Add endpoint, label = `2024` — **Entity key** is `f_2024`, no pattern error.
- [ ] Add period set, name = `Fiscal year` / `Calendar Month` / `calendar_quarter` — **Key** is `fiscal_year_set` / `calendar_month_set` / `calendar_quarter_set`, never the bare reserved key.
- [ ] Create View, label = `Source ID` then `source id` then `SOURCE_ID` — **Key** is `source_id_view` each time.
- [ ] Create View, label = `_record_id` — **Key** is `record_id` (the leading `_` is trimmed, so it isn't the reserved `_record_id`); Save is not refused for a reserved key.
- [ ] A reserved key near the limit still fits once suffixed (no UI label reaches it: every reserved key is short): `cd packages/core && npm run test:unit -- --testPathPattern key.util` passes its "reserved 58-character base is clipped to fit" case. — backend
- [ ] Create Entity, label = `Straße` — **Key** is `stra_e` (ß has no decomposition; spec-accepted).
- [ ] Create Entity, label = `Øre Fjord` — **Key** is `re_fjord`; label = `Ærø` — **Key** is `r`. Valid keys (ø/æ don't decompose); record as an accepted limitation, not a defect, unless product disagrees.
- [ ] Create Entity, label = `İstanbul` — **Key** is `istanbul` (no stray `i_`).

## §2 — Malformed & injection input

- [ ] Create Entity: paste `Customer Orders` into **Key** directly — the pasted text stays as typed (`Customer Orders`, the form doesn't rewrite a user key) and Create is refused client-side with the key-format error; nothing sent.
- [ ] Create Column Definition: type **Key** `Bad Key` — refused on Create with the format error; nothing sent.
- [ ] REST Add endpoint: **Entity key** `2024_sales` → "Use lowercase letters, numbers and underscores, starting with a letter"; `Users` → same error; `f_2024_sales` → no error.
- [ ] Create Entity, label = `<img src=x onerror=alert(1)>` — **Key** is `img_src_x_onerror_alert_1`; the label renders as text (no dialog/alert fires).
- [ ] Create Entity, label = `Robert'); DROP TABLE x;--` — **Key** is `robert_drop_table_x`; nothing else happens.
- [ ] The server still refuses an invalid hand-typed key: `POST /api/connector-entities` (in-page, with the session token) with `key: "Bad Key"` returns 400 and creates nothing; same for `POST /api/column-definitions` with `key: "2024_sales"`. — backend

## §3 — Concurrency & races
- N/A — no new mutation or job path; the forms send the same requests as before, and the key derivation is synchronous local state.

## §4 — Auth & permission boundaries
- N/A — no permission or gate changed; each dialog's open button keeps its existing gate.

## §5 — Multi-tenant isolation
- N/A — no request or query changed; the only org-scoped lookup touched (sheet-entity `keys-in-use`) is #1480's and unchanged here.

## §6 — State & lifecycle abuse
- N/A — beyond "edit never changes the key" (§7), no lifecycle state is involved; keys are immutable after creation as before.

## §7 — Misuse sequences

- [ ] **Edit key, then label:** Create Entity, type label `smoke_1481 One`, set **Key** `chosen`, then change the label to `smoke_1481 Two` — **Key** stays `chosen`.
- [ ] **Edit key back to the derived value, then label:** label `smoke_1481 One` (key `smoke_1481_one`), retype **Key** as `smoke_1481_one` by hand, then change the label to `smoke_1481 Two` — **Key** stays `smoke_1481_one` (a typed key is the user's, even when it equals the derived one).
- [ ] **Clear key, then label:** after the step above, clear **Key**, type `X` on the label — **Key** becomes `smoke_1481_twox`.
- [ ] **Clear key, leave label:** clear **Key** and Create without touching the label — the required error shows on Key; the key does not silently refill.
- [ ] **Clear label while following:** label `smoke_1481 One` then select-all + delete — **Key** is empty; required errors on both.
- [ ] **Reopen after edit:** set **Key** `chosen`, Cancel, reopen — both fields empty and following (typing `abc` gives `abc`).
- [ ] **Reopen with Escape / backdrop:** same as above, closing with Escape — following again.
- [ ] **Period-set preset after a typed name:** type name `smoke_1481 Mine`, then choose **Start from → Fiscal quarters** — the name stays `smoke_1481 Mine`, key `smoke_1481_mine`.
- [ ] **Preset after a key edit:** name empty, **Key** `mine`, choose **Fiscal year** — name becomes `Fiscal year`; **Key** stays `mine` (the user edited it).
- [ ] **Edit an existing unit:** open `Edit smoke_1481 Desk Seats`, rename to `smoke_1481 Other` — **Key** disabled and unchanged (`smoke_1481_desk_seats`); after Save the list still shows it.
- [ ] **Edit an existing view:** open Edit View on `smoke_1481 Café View`, change the label — the key does not change after Save.
- [ ] **Edit an existing REST endpoint** in the workflow: change its label — **Entity key** stays.
- [ ] **Binding name cleared then Apply:** in the review step, clear a pivot **Axis name** and press Enter / Apply — "Name is required.", popover stays, binding unchanged.
- [ ] **Binding key typed into:** type into a pivot binding's read-only **Normalized key** — the value does not change.
- [ ] **Column binding override round-trip:** edit a column binding's key to `custom_key`, Apply, reopen — it shows `custom_key`; set it back to the default, Apply — no override kept (reopen shows the default hint).
- [ ] **Paste a full label at once:** paste `smoke_1481 Café Orders` into Label in one action — **Key** is `smoke_1481_cafe_orders` immediately.
- [ ] **Type fast then Create without blur:** type the label and click Create immediately — the request carries the derived key for the full label, not a stale one-keystroke-behind key. — confirm on the created entity's key, then delete it.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
