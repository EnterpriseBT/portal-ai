# soft-deleted row text leak — Smoke Suite

Manual smoke test for [#1469](https://github.com/EnterpriseBT/portal-ai/issues/1469): a search or filter on a view no longer fails, or behaves differently, because of a record that was deleted. Every curated view in a caller's session now runs its organization and deleted-record guard before the caller's own conditions. The source under a stored SQL filter does the same unless the filter can't fail on any value.

**Branch under test:** `fix/1469-soft-deleted-row-text-leak` (PR to be opened after review; ships in the same release as #1470).

Run **§Preflight** once. After that the sections are independent. Steps tagged `— manual` need a human. Steps tagged `— backend` are checked from the API log, `psql` or the PR body. Every other step can be walked by `/smoke-walk`.

Filing bugs: use the template at the bottom, and keep the issue text behaviour-only until this fix ships.

---

## Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `36e440dd`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/services/portal-sql-parse-like.integration.test.ts` › a well-formed LIKE pattern never fails on a value (#1469) accepts only patterns that no text makes fail | could not load on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-parse-like.integration.test.ts` › a well-formed LIKE pattern never fails on a value (#1469) refuses only patterns that some text makes fail | could not load on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a caller's condition never runs on a row the view hides (#1419) puts a barrier on every curated view, filtered or not, and the meta views | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a caller's condition never runs on a row the view hides (#1419) map tiles a plain map over an unfiltered view lifts its barrier before the reader role | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a caller's condition never runs on a row the view hides (#1419) map tiles a map with a LIKE over an unfiltered view lifts its barrier before the reader role | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) an unfiltered view answers a failing text condition with its live rows | errored on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) an unfiltered view answers it the same with a different table setup | errored on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) the SQL tool answers it with no error | errored on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) a view's own SQL filter never fails because of a deleted record's text | errored on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) the records page reads that view with no error | errored on old source |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) a SQL filter that can fail on a row runs after the guard | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) a soft-deleted row never affects a caller's query (#1469) a pinned view over a base whose SQL filter can fail on a row runs that filter after the guard | caught |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) collects FROM and JOIN relations | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) collects relations inside WHERE sub-selects and scalar sub-selects | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) collects relations inside CTE bodies but not the CTE names themselves | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) resolves CTE names by scope — a later sibling or out-of-scope name is a real relation | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) collects LATERAL, TABLE and set-operation relations | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — relations (#660) reports quoted and schema-qualified names by relname (qualification is judged separately) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — functions (#660) collects every function call, lower-cased, wherever it appears | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — functions (#660) collects set-returning functions in FROM and keeps a pg_catalog qualifier | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — calls (#1370) reports each call's argument count, literals and non-literal positions | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — calls (#1370) count(*) has no arguments | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — calls (#1370) reports nested calls, each with its own arguments | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — calls (#1370) an aggregate's ORDER BY isn't an argument | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — calls (#1370) reports a grammar-rewritten call by the name it parses as | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) a bare SELECT needs the implicit LIMIT | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) an explicit LIMIT does not | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) a top-level aggregate does not (including GROUP BY + AVG) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) ORDER BY without LIMIT still needs it; a window function is not an aggregate | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) MIN/MAX of two or more values is scalar, so the LIMIT still applies (#1370) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) the platform's aggregates count; a dual-form one (IRR) keeps the LIMIT (#1370) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — needsImplicitLimit parity (#660) an aggregate only inside a subquery does not count as top-level | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — rejections (#660) a syntax error is a PORTAL_SQL_FORBIDDEN 'syntax error: …' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — rejections (#660) more than one statement is rejected | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — transform fragments (#660) accepts scalar projections (with aliases) and predicates over the source row | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — transform fragments (#660) rejects any sub-select — the cross-tenant exfiltration shape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — transform fragments (#660) rejects smuggling a relation by closing the wrapper | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — transform fragments (#660) rejects disallowed functions and multi-statement | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — set-operation branches (#660) a WITH inside a UNION branch scopes its CTE to that branch | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — set-operation branches (#660) flags a locking clause on a set-operation branch | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSql — set-operation branches (#660) still reports relations in every branch | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in median(c_amount) AS m | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in var(c_amount) AS v | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in sum(c_amount) AS total | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in npv(0.1, c_amount ORDER BY c_period) AS n | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in count(*) AS n | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the aggregate in percentile(array_agg(c_amount), 0.9) AS p | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the window function in ema(c_close, 0.2) OVER (ORDER BY c_day) AS e | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the window function in avg(c_close) OVER (ORDER BY c_day ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) AS sma | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the window function in lag(c_close) OVER (ORDER BY c_day) AS prev | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses the window function in c_amount / sum(c_amount) OVER () AS share | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) refuses one in a WHERE fragment too | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — one row at a time (#1370) accepts per-row library functions, including the array forms | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — commented fragments (#667) a projection with a trailing comment still parses against the source row | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — commented fragments (#667) a WHERE fragment with a trailing comment still parses | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) allows c_a > 1 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) allows c_a > 1 OR c_b < 2 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) allows (c_a > 1) AND (c_b < 2) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) allows c_a IN (1, 2) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) allows c_a > 1 -- trailing note | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) refuses a fragment that escapes its parentheses: c_a > 1) OR (c_b < 2 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669) refuses a fragment that escapes its parentheses: c_a > 1) AND (c_b < 2 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) allows a fragment that stays one conjunct: c_a > 1 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) allows a fragment that stays one conjunct: c_a > 1 OR c_b < 2 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) allows a fragment that stays one conjunct: (c_a > 1) AND (c_b < 2) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) allows a fragment that stays one conjunct: c_a > 1 AND c_b < 2 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) refuses an OR-escape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) refuses an AND-escape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) refuses a fake cursor appended by the fragment | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › assertConjunction — the WHERE is exactly these conjuncts (#671) refuses a WHERE whose last conjunct isn't the server's cursor | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) gives a library function's signature for its 42883 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) names the call alone for a function with no signature | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) explains a polymorphic function's mismatched values (42804) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) leaves 42883 operator does not exist: text + integer alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) leaves 42804 argument of WHERE must be type boolean, not type integer alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) leaves 42P01 relation "x" does not exist alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › functionTypeError (#1370) leaves undefined function margin(text) does not exist alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) says what a 22012 data exception is, never Postgres's message | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) says what a 22008 data exception is, never Postgres's message | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) says what a 22P02 data exception is, never Postgres's message | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) says what a 2201E data exception is, never Postgres's message | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) names a library function given OVER, with its signature | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) names any other function given OVER | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) leaves 42809 "x" is not a table alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) leaves 42883 function foo() does not exist alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › executionValueError (#1370) leaves undefined division by zero alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › collectPeriodSetKeys (#1370) collects each distinct literal key passed to a period function | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › collectPeriodSetKeys (#1370) is empty without period functions | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › periodSetError (#1370) translates the period functions' unknown key | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › periodSetError (#1370) leaves any other 22023 alone | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks ema(c_close, 0.2) OVER (ORDER BY c_day) AS e whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks sum(c_amount) OVER (ORDER BY c_day) AS running whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks rank() OVER (ORDER BY c_amount DESC) AS r whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks median(c_amount) OVER (PARTITION BY c_region) AS region_median whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks count(*) OVER () AS n whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) marks c_amount / sum(c_amount) OVER () AS share whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) leaves a one-row projection on the paged path | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) makes a mixed projection whole-source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) refuses the aggregate without OVER in sum(c_amount) AS total | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) refuses the aggregate without OVER in median(c_amount) AS m | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) refuses the aggregate without OVER in count(*) AS n | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) refuses the aggregate without OVER in sum(c_amount) OVER () - avg(c_amount) AS gap | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) still refuses a relation, a sub-select and an unknown function | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › parseTransformProjection — whole-source windows (#1417) leaves parsePortalSqlExpression refusing windows for both kinds | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) appends the record id to a ROWS frame's ORDER BY | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) keeps a sort direction and adds an ORDER BY to an unordered ROWS frame | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) orders row_number, ntile, lag and lead by the record id last | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) leaves peer-aware windows, and one already tiebroken, as written | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) finds the frame past strings, quoted names and comments that say rows | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) leaves the rank family alone, even over a ROWS frame | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) tiebreaks row_number before an explicit RANGE or GROUPS frame | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) tiebreaks an order-sensitive function under the default frame | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) leaves frames that treat ties as a unit, and unordered windows, as written | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › tiebreakTransformWindows (#1417) rewrites each window in a projection with several | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom AS geom FROM parcels | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT * FROM parcels | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT p.* FROM parcels p | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT p."c_geom" AS geom, c_name FROM parcels AS p | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT _q.*, _q."c_geom" AS geom FROM (
SELECT c_geom, c_name FROM parcels WHERE c_amount > 5
) _q | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name = 'a' AND (c_amount BETWEEN -1.5 AND 2 OR NOT c_active = true) | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name IN ('a', 'b') AND c_name <> 'c' AND c_name != 'd' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_geom IS NOT NULL AND c_payload IS NULL | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE '2026-01-01' <= c_sold AND c_seen < '2026-01-01' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_amount NOT IN (1, 2) AND c_amount NOT BETWEEN 3 AND 4 | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name LIKE 'a%' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name NOT LIKE '%a_' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name ILIKE '%a%' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name NOT ILIKE 'a\\' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name ~~* 'a' AND c_name !~~ '' | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) passes SELECT c_geom FROM parcels WHERE c_name LIKE 'a%' OR (c_amount > 1 AND NOT c_name ILIKE 'b') | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a function in the output | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses arithmetic in the output | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a cast in the output | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a function in the filter | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses arithmetic in the filter | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a cast in the filter | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a cast constant | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE ending in a lone escape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses an ILIKE ending in an escaped backslash and a lone escape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE with an ESCAPE clause | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE with the pattern on the left | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE with a column as the pattern | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE with a cast pattern | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE with a NULL pattern | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a LIKE on a number column | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses SIMILAR TO | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a regular expression | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a column against a column | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a column in an IN list | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a column as a BETWEEN bound | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a JSON comparison | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses an array comparison | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses = ANY | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a geometry comparison | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a row comparison | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a whole-row reference | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a whole-row function call by name | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a JSON path | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a CASE | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a join | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses two sources | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a sub-select in the filter | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a sub-select in the output | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses an unsafe inner query | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a CTE | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a set operation | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses DISTINCT | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses GROUP BY | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses HAVING | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses ORDER BY | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses LIMIT | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses OFFSET | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a sampled source | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses renamed source columns | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses VALUES | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a column the view doesn't have | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses another source's name | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses an output name used twice | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a view this session doesn't filter | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a qualified view | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) refuses a qualified operator | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › rowSafeSelect (#1419) follows a renamed column to its real type, so text can't pass as geometry | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) accepts "" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) accepts "a%" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) accepts "a\\\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) accepts "\\%" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) accepts "\\\\\\\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) refuses "\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) refuses "a\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) refuses "a\\\\\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isWellFormedLikePattern (#1469) refuses "%_\\" | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) accepts a filter of comparisons and well-formed LIKEs | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) refuses a spatial function | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) refuses arithmetic | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) refuses a LIKE ending in a lone escape | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) refuses a column the entity doesn't have | could not load on old source |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` › isRowSafeFilterSql (#1469) refuses text that doesn't parse | could not load on old source |

42 other cases in these files passed on both sources.

Each failure's output is kept out of the repo until this fix ships; the test names and results above are the record.

---

## Preflight

### Environment

- [ ] `git checkout fix/1469-soft-deleted-row-text-leak` in its worktree, then `npm run worktree:up -- --e2e` (slot 4: web :3040, API :3041).
- [ ] `npm run build --workspace=packages/core`, then `npm run dev:agent`. No migration on this branch.
- [ ] Sign in as the e2e owner and land on the dashboard of the `e2e-fixture` org.

### Fixtures

| Alias | Shape | How |
|---|---|---|
| **sites** | A File Upload entity `smoke_1469_sites` with text columns `name`, `code` and `note`, and 6 records. Live rows have whole-number codes (`10`, `20`, `30`, `40`, `50`). One more row, **Retired depot**, has code `N/A`. | Import a CSV with those rows, then delete **Retired depot** from the records page. |
| **all-sites view** | A curated view over **sites** with no filter. | Views → Create view. |
| **coded-sites view** | A curated view over **sites** with the SQL filter `code::int >= 20`. | Views → Create view → SQL filter. |
| **named-sites view** | A curated view over **sites** with the SQL filter `name LIKE 'S%'`. | As above. |
| **station** | A station with the `data_query` toolpack and the three views attached. | Stations → Create station. |

The deleted record's code is the only value in the entity that can't be read as a number. That is what each section relies on.

### Reset between runs

- [ ] Delete the three views, the station and the **sites** connector, then re-import. Nothing else changes state.

## §1 — A caller's condition over an unfiltered view (slice 2)

- [ ] In the station's portal, ask: "Using sql_query on the all-sites view, list name and code where code::int > 15, ordered by code."
- [ ] Expected: four rows (codes 20, 30, 40, 50), no error, and no mention of **Retired depot** or `N/A` anywhere in the answer or the tool result.
- [ ] Ask: "Using sql_query on the all-sites view, count the rows where code::int > 0."
- [ ] Expected: `5`.
- [ ] Records page for the all-sites view: search `depot`.
- [ ] Expected: no records, no error toast.

## §2 — A stored SQL filter that could fail on a deleted value (slice 3)

- [ ] Open the coded-sites view's records page as its author.
- [ ] Expected: four records (codes 20–50), no error, no warning, and no hint that any other record exists.
- [ ] Edit the view: the SQL filter's preview shows the same four records and no error.
- [ ] Share the coded-sites view **Read** with the e2e **member**, sign in as them and open its records page. (The member reads no entity of their own, so the share is their only access.)
- [ ] Expected: the same four records, no error.
- [ ] In the portal, ask: "Using sql_query on the coded-sites view, list every name and code."
- [ ] Expected: the same four rows, no error.

## §3 — A row-safe stored filter still answers the same (slices 1 and 3)

- [ ] Open the named-sites view's records page.
- [ ] Expected: only the live records whose name starts with `S`. The deleted record never appears, even if its name matches.
- [ ] In the portal, ask: "Using sql_query on the named-sites view, list names containing 'depot'."
- [ ] Expected: no rows, no error.
- [ ] `— backend`: the API log shows no statement-timeout or barrier warning for these reads.

## §4 — Map tiles over an unfiltered view (slice 2)

- [ ] `— manual` With a point-geometry entity in the fixture org (any connector whose records carry a location), pin a map of its unfiltered view and pan and zoom across several tiles.
- [ ] Expected: tiles load at the same speed as on `main`, with no `MAP_TILE_BUSY` and no timeout.
- [ ] `— backend` The tile-session integration tests on this branch pass. They cover lifting the barrier for a row-safe tile, including a well-formed `LIKE`.

## §5 — Measurements, docs and release note (slice 4)

- [ ] `— backend` The PR body carries the measurement table from slice 4, and no read is near the 30 s limit at the measured sizes. The unfiltered spatial join is the known slow case: it's fixed by #1470, which ships in the same release.
- [ ] `— backend` `git diff main...HEAD -- apps/api/drizzle` is empty: no migration.
- [ ] `— backend` `docs/DEPLOYMENT_SECURITY_REVIEW.md` says every curated session view is a barrier, and `release-notes/unreleased/1469-soft-deleted-row-text-leak.md` reads in the user's terms.

## §6 — Error and edge cases

- [ ] In the portal, ask: "Using sql_query on the all-sites view, list name where code::int > 15 and note is null." Expected: the matching live rows, no error.
- [ ] A query whose condition fails on a **live** value still errors as before. Temporarily edit a live record's code to `abc`, then repeat §1's first prompt. Expected: the usual conversion error, naming no other record. Then restore the code.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro (behaviour only: no query plans or internals) · Identifiers (org, view and entity ids):

## Walk record

Evidence only, not a confirmation: the boxes above stay for the human. §1–§3 and §5 onward were walked by the agent on 2026-12-29 on slot 4: 21 steps verified, none mismatched. §4's maps needed an entity with locations, which this fixture lacks. They were walked by the human on 2026-12-31 on #1470's branch, which carries this fix, over a 200,000-point entity: maps drew fast, and no deleted point showed at any zoom (`docs/SPATIAL_JOIN_BARRIER_INDEX.smoke.md` §5 and its adversarial "map after deletes").
