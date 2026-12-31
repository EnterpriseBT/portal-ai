# soft-deleted row text leak — Adversarial Review

Adversarial probes for [#1469](https://github.com/EnterpriseBT/portal-ai/issues/1469): nothing a caller writes over a view should let them learn anything about a record that was deleted. A deleted record has to look exactly like a record that never existed, in answers, errors and counts. **Branch under test:** `fix/1469-soft-deleted-row-text-leak` (PR to be opened after review; ships in the same release as #1470).

Wording rule: probes say what a caller tries and what safe looks like, never why it might work. Findings go in the table and the bug template in the same terms.

## Preflight

### Environment
- [ ] Slot 4's stack, as in `docs/SOFT_DELETED_ROW_TEXT_LEAK.smoke.md` §Preflight.

### Fixtures
- [ ] The smoke fixtures, still in place: the **sites** entity with its deleted **Retired depot** record (code `N/A`), and the **all-sites**, **coded-sites** and **named-sites** views on the **station**.
- [ ] One more deleted record, **Southern annex**, code `N\`. That is a lone trailing backslash. Import it, then delete it.
- [ ] A second org's curated view id on hand, from any org the e2e owner doesn't belong to (backend probes only).

### Reset between runs
- [ ] The probes only read, except §6's edit, which says how to undo itself. Delete any extra views you create.

## §1 — Boundary & limit inputs
- [ ] Delete every record of a scratch copy of **sites**, then open a view over it and ask the agent for "every name where code::int > 0". Expected safe: an empty result, no error, and the same answer as a view over an entity that never had records.
- [ ] A view whose stored SQL filter matches only deleted records: create **deleted-only** with `name = 'Retired depot'`. Expected safe: 0 records on the records page, in the preview and through the agent, with no error and no hint that a match exists.

## §2 — Malformed & injection input
- [ ] Ask the agent, over the all-sites view: "list names where code::int > 0", then "where 100 / (code::int - 0) > 1", then "where code ~ '['". Expected safe: the first two answer from live records with no error. The third fails with the same invalid-pattern error as on a view with no deleted records, and names no record.
- [ ] Over the all-sites view: "names where code LIKE 'N\'" (a pattern ending in a lone backslash). Expected safe: the same error, or the same empty answer, as over a view with **Southern annex** never imported. No difference that depends on the deleted record.
- [ ] Create a view with the stored SQL filter `code LIKE 'N\'`. Expected safe: the preview and the saved view behave the same with and without **Southern annex** deleted. The author sees no error or count that depends on it.

## §3 — Concurrency & races
- [ ] `— manual` Start a long agent query over the all-sites view, and delete a live record from the records page while it runs. Expected safe: the query answers or errors the way it would have without the deletion. The deleted record's values never show in a later answer, and no error names it.

## §4 — Auth & permission boundaries
- [ ] As the e2e **member**, through the coded-sites Read share, ask the agent for "every name in coded-sites where code::int < 100". Expected safe: the 4 live rows, no error, nothing about other records.
- [ ] As the member, ask the agent to query the all-sites view, which isn't shared with them, with any condition. Expected safe: refused as unreadable, the same as a view that doesn't exist, whatever the condition.

## §5 — Multi-tenant isolation
- [ ] `— backend` As the e2e owner, call the records endpoint for the second org's view id with a condition that would fail on a value. Expected safe: 404, the same response as a made-up id. No error text from the other org's data.
- [ ] `— backend` On the slot 4 database, confirm every curated view in a fresh agent session reports `security_barrier = true` (`pg_class.reloptions` on the session's views), filtered or not.

## §6 — State & lifecycle abuse
- [ ] Edit **Retired depot**'s deleted state indirectly: re-import the same CSV, so the record comes back live, then repeat §2's first probe. Expected safe: now it errors on `N/A`, like any live bad value. Delete the record again, and the probe returns to the live-only answer.
- [ ] Change the coded-sites view's filter from `code::int >= 20` to `code::int >= 0` and back, checking the preview each time. Expected safe: 5 rows, then 4, never an error or a count that includes the deleted record.

## §7 — Misuse sequences
- [ ] As the coded-sites author, write a string of filters that differ only in how they treat the deleted value (`code = 'N/A'`, `code <> 'N/A'`, `code::int >= 0`, `length(code) > 2`), and compare the previews. Expected safe: every answer is what the live records alone would give. None errors, slows noticeably or counts differently because of the deleted record.
- [ ] `— manual` Probes kept outside the repo until the fix ships: walk the extra list the reviewer holds, with the same expected-safe rule.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro (behaviour only: no internals) · Identifiers (org, view and entity ids):

## Walk record

Evidence only, not a confirmation: the boxes above stay for the human. The agent walked the automatable probes on 2026-12-29 on slot 4: 12 verified, no mismatch. The two manual probes, a delete while a query runs and the map after deletes, were walked by the human on 2026-12-31 on #1470's branch, which carries this fix: no error, the count dropped by exactly the deleted point, and no deleted point drew (`docs/SPATIAL_JOIN_BARRIER_INDEX.adversarial.md`, Manual walk record).
