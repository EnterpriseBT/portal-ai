# A text condition can reveal a soft-deleted row — Plan

**This plan implements, test-first, the barriers that keep a soft-deleted wide row out of reach of caller and filter-author conditions. It also adds well-formed `LIKE`/`ILIKE` to the row-safe allow-list, so row-safe filters and tiles keep their indexes.**

Spec: `docs/SOFT_DELETED_ROW_TEXT_LEAK.spec.md`. Discovery: `docs/SOFT_DELETED_ROW_TEXT_LEAK.discovery.md`. Issue: #1469. It builds on #1419 (PR #1468, merged as `c25343c1`): the barriers on filtered views, `rowSafeSelect` and `liftBarrierOf`.

There are four slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `fix/1469-soft-deleted-row-text-leak`**: one fix, one PR (`docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR"). No migration.

Run only the touched test files, from `apps/api`. Never invoke jest directly, and never run the full suites locally; CI shards them.

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` (and `npm run format:check`) at the boundary.
5. Commit, then start the next slice.

**Sequencing rationale.**
- **Slice 1** is the leaf: a pure parse rule plus its Postgres pin. Nothing depends on it yet, and slices 2 and 3 both use it.
- **Slice 2** puts the barrier on unfiltered views, the issue's first case. Its tile case relies on slice 1, so a `LIKE` tile still lifts.
- **Slice 3** closes the filter-author path, the issue's second repro, using slice 1's rule to keep row-safe filters fast.
- **Slice 4** holds the measurement and the security-review doc. It is docs only, after the code is final.

---

## Slice 1 — Well-formed `LIKE`/`ILIKE` is row-safe

This slice adds `isWellFormedLikePattern` and the new `isRowSafeCondition` shape (spec Surface, "`isRowSafeCondition`"). It also adds the exhaustive test that pins the rule against Postgres. The only behaviour change is that a map tile whose pipeline uses a well-formed `LIKE` now lifts its barrier, which the pin proves safe.

**Files**

- Edit: `apps/api/src/services/portal-sql-parse.util.ts`: `isWellFormedLikePattern` (exported), and the `LIKE` branch in `isRowSafeCondition` (`:552`). The branch covers `AEXPR_LIKE`/`AEXPR_ILIKE`, plus `AEXPR_OP` named `~~` `!~~` `~~*` `!~~*`, with a text column on the left and an `A_Const` string on the right.
- Edit: `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts`: cases inside `describe("rowSafeSelect (#1419)")` (`:775`), plus a new `describe("isWellFormedLikePattern (#1469)")`.
- New: `apps/api/src/__tests__/__integration__/services/portal-sql-parse-like.integration.test.ts`: the pin.
- New: `release-notes/unreleased/1469-soft-deleted-row-text-leak.md`: `kind: fix`, with the wording confirmed in the spec ("A search or filter on a view no longer fails because of a record that was deleted."). It is the first slice to touch `apps/api/src`, so `lint:release-notes` never fails the branch.

**Steps**

1. **Tests (spec Unit: `isWellFormedLikePattern` ×6, accepts ×6, refuses ×8; Integration: LIKE pin ×2).**
   - The pin generates patterns of up to 4 characters over `a A % _ \ é` and texts of up to 3 characters, plus `''` and a long mixed text.
   - Postgres judges every pair through a `pg_temp` plpgsql helper (`perform t like p` / `ilike`, returning whether it raised).
   - Assert two things: every accepted pattern never raises, and every refused pattern raises on its constructed prefix text, as the spec defines it.
   - Run: the unit cases fail. The pin fails only to compile, because the export is missing.
2. **Implement** the predicate and the branch. Green.
3. Lint + type-check + format:check.

**Done when:** all 22 cases pass. `rowSafeSelect`'s signature is unchanged, and the existing `rowSafeSelect (#1419)` cases still pass.

**Risk:** the `A_Const` shape. libpg-query gives `{ A_Const: { sval: { sval } } }`; a `NULL` constant has `isnull` and no `sval`, and must be refused. Add that as one of the refuse cases if it isn't already covered by "non-constant".

---

## Slice 2 — Every curated view in a caller's session is a barrier

This slice covers spec Surface "`buildViewsForSession`": `{ barrier: true }` for unfiltered views, and every emitted curated view registered in `barrierViewColumns`.

**Files**

- Edit: `apps/api/src/services/portal-sql.service.ts:2090-2101`: an unconditional barrier, `barrierViewColumns.set(...)` for every emitted view, and the comment that names #1469 rewritten as the reason.
- Edit: `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts`.

**Steps**

1. **Tests (spec Integration, session).** Add `describe("a soft-deleted row never affects a caller's query (#1469)")`.
   - Setup: deleted wide rows sharing a text value, then `ANALYZE` of `er__<parcels>`.
   - Unfiltered view, a caller's text condition that fails on that value: once with the table as built and once with a different table setup (its text index dropped). Expect no error and only the live rows. (2)
   - The same condition through `runSqlQuery`. (1)
   - The existing case at `:690` flips: `ddl("parcels_view")` contains `security_barrier = true` with no filter. (edit)
   - Map tiles over the **unfiltered** view: a plain pipeline and one with `"c_name" ILIKE 'n%'`. Both lift the barrier (`liftedAt >= 0` and `< roleAt`). The second depends on slice 1. (2)
   - The records-page search over a view whose deleted rows match the term returns no error and no deleted rows. (1) This case is a **pin**: it passes before the change too, because the server escapes the term. Say so in the test's comment.
   - Run: the new caller and DDL cases fail.
2. **Implement** the two-line change in `buildViewsForSession`. Green.
3. Re-run the neighbouring suites that read session DDL or the scope hash:
   - `portal-sql-scope-hash.test.ts`, `portal-sql-view-memo.test.ts`, `portal.service.test.ts` (unit);
   - `portal-sql-view-session`, `portal-sql.service` and `portal-sql-principal-session` (integration).

   Fix any assertion that pinned "no barrier on an unfiltered view".
4. Lint + type-check + format:check.

**Done when:** the 6 new cases and the edited one pass, and the neighbouring suites are green.

**Risk:** a test elsewhere that asserts on plan shape or timing over an unfiltered view. Find it with `grep -rn "parcels_view\|security_barrier" apps/api/src/__tests__` before implementing. `resolveScopeHash` changes for every station, so the dissolve cache rebuilds once after deploy. That is expected and named in Cross-slice notes.

---

## Slice 3 — `__src` is a barrier unless the SQL filter is row-safe

This slice covers spec Surface "`isRowSafeFilterSql`", "`buildGuardedViewStatements`", "`buildGuardedView`" and "`buildComposedGuardedView`".

**Files**

- Edit: `apps/api/src/services/portal-sql-parse.util.ts`: `isRowSafeFilterSql(fragment, columns)`, built on `parsePortalSqlExpression(fragment, "where")` and slice 1's rule. It never throws.
- Edit: `apps/api/src/services/portal-sql.service.ts`:
  - `buildGuardedViewStatements` (`:677`) gains `sourceBarrier?: boolean`, default true.
  - `buildGuardedView` (`:2525`) passes `!isRowSafeFilterSql(...)`, and false for the broken fallback.
  - `buildComposedGuardedView` (`:2582`) passes true when either SQL filter isn't row-safe. Form-built filters count as row-safe (confirmed).
- Edit: `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts`, `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts`.

**Steps**

1. **Tests.**
   - Unit, `isRowSafeFilterSql`: one fragment returns true. Five return false: `ST_DWithin`, arithmetic, a trailing escape, an unknown key, and an unparseable fragment. (6)
   - Integration: a SQL filter whose condition fails on the deleted rows' value, read in the agent session and through the records page (`buildSingleViewSession`). Expect no error and no rows. (2)
   - The row-safe filter `name ILIKE '%near%'`: `__src` DDL has no `security_barrier`, and in `EXPLAIN` of a read its condition sits on the wide table's own scan. (1)
   - The non-row-safe filter `amount / 1 > 0`: `__src` is barrier'd. (1)
   - A composed pin over a base whose SQL filter isn't row-safe: `__src` is barrier'd. (1)
   - Run: they fail.
2. **Implement.** Build the key → `pgType` map from `stmt.columns` (`normalizedKey`, `pgType`), which `buildGuardedView` already loads. Green.
3. Re-run the #1419 cases in the same file (`:502` onward). They use the row-safe `name = '…'` filters, so their `__src` stays barrier-free and they must still pass unchanged.
4. Lint + type-check + format:check.

**Done when:** the 11 cases pass, the #1419 and #644 describes in `portal-sql-view-session` are green, and `portal-sql-parse.util.test.ts` is green.

**Risk:** the `EXPLAIN` case must not depend on which index Postgres picks on a small table (`apps/api/CLAUDE.md`). It checks structure only: the filter's condition sits on the table's own scan, not on a view scan above it.

---

## Slice 4 — Measurement and the security-review doc

**Files**

- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md:97`, `:158`, worded as the spec's "Docs and release note" section gives it.

**Steps**

1. **Measure** per the spec's Measurement table, on a scratch Postgres 17 database or local temp tables. Use the session DDL from `main` and from the branch, and take the median of 5 runs. Nothing is committed for this; the numbers go in the PR body. Stop and raise the fallback if any read approaches 30 s.
2. **Docs.** Edit the two security-review rows. Then run `npm run lint:doc-pointers` (root) and the permission-copy guard tests that scan `docs/`.
3. Commit (`docs(api): …`).

**Done when:** the numbers are recorded in the PR and the doc no longer lists #1469 under "Not covered".

**Risk:** none in code. If a measurement is far worse than #1419's numbers, stop before `/maid`.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `LIKE` row-safe rule, the Postgres pin, release note | 22 cases; existing `rowSafeSelect` cases green |
| 2 | Barrier on unfiltered views and their tiles | 6 new + 1 edited; neighbouring session suites green |
| 3 | Conditional `__src` barrier | 11 cases; #1419/#644 describes green |
| 4 | Measurement in the PR; `DEPLOYMENT_SECURITY_REVIEW.md` | Doc checks green |

Total ≈ 39 cases.

## Cross-slice notes

- **No migration.** If any slice finds it needs one, stop and flag it: #1459 holds the migration slot.
- **Test setup.** The slice 2 and 3 tests need several deleted rows sharing a text value and an `ANALYZE` after they exist. Without that setup they can pass on `main` and prove nothing, so slices 2 and 3 each check that their new cases fail before the change.
- **Public repo.** Test names, comments and commit messages describe behaviour ("a soft-deleted row never affects a query"), never how the gap worked (confirmed decision 4).
- **Doc sync.** `DEPLOYMENT_SECURITY_REVIEW.md` (slice 4) and the release note (slice 1). No Help, glossary, tool-description or `system.prompt.ts` surface changes: what users and the agent can do is unchanged.
- **Dissolve rebuild.** Slice 2 changes every station's scope hash. Maps over unfiltered views draw unmerged shapes until the precompute re-runs, as after #1468. Say so in the PR body.
- After slice 4: `/maid`, then `/code-review` and `/security-review` (required: this touches data access). Then `/smoke` and `/adversarial-review`.

## Next step

Implementation begins on this branch with slice 1, tests first and one commit per slice, once the discovery, spec and plan are confirmed.
