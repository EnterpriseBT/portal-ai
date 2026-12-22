# PLATFORM_SQL_FUNCTION_LIBRARY — Smoke Suite

Manual smoke test for [#1370](https://github.com/EnterpriseBT/portal-ai/issues/1370): the platform SQL function library (financial, ratio, statistical and period functions callable from every SQL surface), `function_lookup`, Help's Functions tab, and the Financial pack's retirement. **Branch under test:** `feat/1370-platform-sql-function-library` (PR [#1416](https://github.com/EnterpriseBT/portal-ai/pull/1416)).

Run **§Preflight** once. After it, each section is independent. Steps without a tag are agent-walkable by `/smoke-walk`; `— manual` needs a person; `— backend` is checked in `psql` / `db:studio` or with an in-page API probe.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1370-platform-sql-function-library && git pull --ff-only`
- [ ] `npm install` (the `financial` and `technicalindicators` dependencies are gone), then `npm run build --workspace=packages/core` (the registry and content changed; the dev servers run core's dist).
- [ ] `cd apps/api && npm run db:migrate && cd ../..`: migrations **0162–0168** apply cleanly (`platform` schema, financial functions, aggregates, float ratio overloads, period functions, Financial pack retirement, aggregates at volume). `npm run dev` seeds but doesn't migrate. — backend
- [ ] `npm run dev` boots cleanly (API :3001, web :3000); log in lands on the dashboard.
- [ ] `psql` on the dev DB: `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'platform'` is non-zero, and `SELECT has_schema_privilege('portalai_sql_reader', 'platform', 'USAGE')` is `t`. — backend

### Fixtures

| Alias | What | How |
|---|---|---|
| **station** | A station with the `data_query` pack (it carries `sql_query`) | The org's Playground station, or any station; check its packs on the station page |
| **flows** | An entity `cash_flows` with columns `property` (text), `period` (number), `amount` (number), `paid_on` (date) | Upload a CSV: property A: period 0 / -1000 / 2026-01-01, 1 / 300 / 2026-07-01, 2 / 400 / 2027-01-01, 3 / 500 / 2027-07-01; property B: period 0 / -500 / 2026-01-01, 1 / 600 / 2027-01-01. Attach it to **station** |
| **loans** | An entity with `noi` (number, unit USD) and `debt_service` (number, unit USD) | Upload a CSV: noi 120000 / debt_service 100000; noi 80000 / debt_service 0. Set USD on both in the column's settings |
| **campaign** | A one-off period set `campaign_window`: one period "Spring push", 2026-03-15 to 2026-09-14 | Settings → Calendar → Add, as a caller with `org.write` |

### Reset between runs

- [ ] Delete the pins and curated views §6 creates (the pin first, then `campaign_window` if you want to re-add it). Everything else is read-only.

---

## §1 — The functions answer in `sql_query` (slices 2–4, 11)

In a portal on **station**:

- [ ] Prompt: **"Using SQL, what's the monthly payment on a $200,000 loan at 6% a year over 30 years?"** The agent calls `sql_query` with `PMT(0.06/12, 360, 200000)` (or equivalent) and reports **-1199.10** (spreadsheet sign: a payment is negative).
- [ ] Prompt: **"Run `SELECT MARGIN(100, 60) AS m, GROWTH_RATE(10, 0) AS g`"**. The result row is `m = 0.4`, `g` empty (NULL), and the query doesn't fail.
- [ ] Prompt: **"What's the IRR of each property's cash flows in cash_flows, ordered by period?"** The query uses `IRR(amount ORDER BY period)` (or `IRR(array_agg(amount ORDER BY period))`) grouped by property. Property A ≈ **0.0890** (8.90%), property B = **0.2** (20%).
- [ ] Prompt: **"Run `SELECT IRR(ARRAY[100, 200, 300]::float8[]) AS r`"** (no sign change). One row, `r` empty (NULL), no error.
- [ ] Prompt: **"Show the XNPV at 8% and XIRR of property A's flows by paid_on"**. The query passes `array_agg(amount ORDER BY paid_on)` and `array_agg(paid_on ORDER BY paid_on)`; XIRR ≈ **0.1864** (18.6%) and XNPV ≈ **104.76**.
- [ ] Prompt: **"Show the amortization schedule for $200,000 at 6% over 360 months"**. The query is `SELECT * FROM AMORTIZATION_SCHEDULE(200000, 0.06/12, 360)` (or the annual-rate form the function's Help entry shows). **360 rows**; the last row's balance is **0**; the sum of payments equals principal plus the sum of interest (ask the agent for the totals, or check in the result table).
- [ ] Prompt: **"What's the median and 90th percentile of amount in cash_flows?"** Median is **350** and the 90th percentile **550**, via `PERCENTILE(array_agg(amount), 0.9)`.

## §2 — Units carry through (slice 8)

- [ ] Prompt: **"Using SQL, show each loan's noi, debt_service, DSCR and noi rounded to the thousand"**. The NOI and ROUND(noi, -3) columns show USD; the DSCR column has **no unit**. First row DSCR = **1.2**; second row DSCR is empty (NULL, the zero-debt row), and the query doesn't fail.

## §3 — The gate explains refusals (slices 5–6, 1370 review)

- [ ] Prompt: **"Run exactly this SQL: `SELECT PMT(0.05, 360) AS p`"**. The tool result is a refusal naming **PMT's signature** (`PMT(rate, nper, pv, [fv], [type])`, "takes 3 to 5 arguments, got 2") and pointing at **function_lookup**.
- [ ] Prompt: **"Run exactly this SQL: `SELECT FOO_BAR(1) AS x`"**. Refused as not allowed, naming `function_lookup`.
- [ ] Prompt: **"Run exactly this SQL: `SELECT platform.pmt(0.05, 360, 1000)`"**. Refused (schema-qualified call), no result.
- [ ] Prompt: **"Run exactly this SQL: `SELECT replace('abc', 'b', 'x') AS r`"**. Answers `axc` (no reserved-verb refusal).

## §4 — `function_lookup` is a declared companion (slice 5)

- [ ] On **station**, prompt: **"Which function gives debt service coverage?"**. The agent calls `function_lookup` (tool-call panel) and names **DSCR** with its signature.
- [ ] Prompt: **"How do I compute a loan payment in a query?"**. `function_lookup` returns **PMT** with its signature and example.
- [ ] On a station **without** `data_query` (remove the pack on a scratch station, or use one that never had it), open the station's tool list (or ask the agent "Which tools do you have?"): `function_lookup` is **not** offered.

## §5 — Help's Functions tab (slice 9)

- [ ] Open `/help?tab=functions`. A **Functions** tab is selected, listing functions grouped by family (financial, ratios, statistics, dates and periods, logic, …).
- [ ] Expand **PMT**: it shows the signature, its arguments, an example and when it returns NULL.
- [ ] Expand **TODAY** (or NOW): it says the value changes with the clock.
- [ ] In Help's search box, type **"debt service coverage"**: DSCR is in the results. Type **"loan payment"**: PMT is first or near the top. Type **"PERCENTILE"**: PERCENTILE is first.
- [ ] Open `/help?tab=functions#function-entry-pmt` directly: the page scrolls to PMT's entry (deep link from `functionHelpUrl`).
- [ ] Prompt the agent: **"What does the XIRR function do?"**. `platform_help` returns a help block quoting XIRR's entry (signature and example), with a link that opens it on the Functions tab.
- [ ] Glossary tab: **Function Library** and **Period Function** entries exist.
- [ ] Troubleshooting tab: the entry **"The assistant won't fill a column with a running total, rolling average or group statistic"** exists.
- [ ] Keyboard only: Tab into the Functions tab, open an entry with Enter/Space, the focus outline is visible and the expanded state is announced (`aria-expanded`). — manual

## §6 — Period functions over the org's calendar (slice 7)

- [ ] Settings → Calendar: note the org's fiscal year set (e.g. a fiscal year starting in a month other than January if you set one; otherwise the calendar year).
- [ ] Prompt: **"Using SQL, show each cash_flows row's paid_on with PERIOD_OF(paid_on, 'fiscal_quarter') and PERIOD_START(paid_on, 'fiscal_quarter')"**. Names match the calendar's quarter names; `2026-07-01`'s quarter starts on the quarter boundary Settings → Calendar shows.
- [ ] Change the fiscal year's start month in Settings → Calendar (needs `org.write`), re-run the same prompt: the quarter names and starts **change** to the new calendar. Change it back.
- [ ] Prompt: **"Show PERIOD_OF(paid_on, 'campaign_window') and PERIOD_OF(paid_on, 'quarter') for each cash_flows row"**. `2026-07-01` is in **Spring push**; `2026-01-01` and `2027-01-01` are empty (outside the window); quarters fill every row.
- [ ] Pin that result to a dashboard. Then Settings → Calendar → delete `campaign_window`: the delete is **refused** (409), naming that it's in use.
- [ ] Delete the pin, then delete `campaign_window` again: it succeeds.
- [ ] Prompt: **"Run exactly this SQL: `SELECT PERIOD_OF(paid_on, property) FROM cash_flows`"**. Refused: the set key must be a quoted literal.
- [ ] Prompt: **"Run exactly this SQL: `SELECT PERIOD_OF(DATE '2026-05-01', 'no_such_set')`"**. Refused, naming the unknown key and listing the org's keys.

## §7 — The Financial pack is retired (slice 10)

- [ ] Toolpacks page: no **Financial** pack; no pack shows the Paid icon it used to carry.
- [ ] Settings → Billing (or the plan comparison): no plan lists a Financial pack.
- [ ] As a **Free**-tier org (`portalai tier` local, or the e2e org's tier set to Free in `db:studio` → `organizations`/tier assignment), prompt: **"Using SQL, what's the NPV at 10% of -1000, 300, 400, 500?"**. `sql_query` answers (no tier refusal): **-21.04** if the agent treats -1000 as today's flow (`-1000 + NPV(0.1, ARRAY[300,400,500])`), or **-19.12** with spreadsheet NPV over all four (first flow discounted a period).
- [ ] The marketing site (`npm run dev --workspace=apps/site`, :3002) → Features: the copy names financial functions in every query and no Financial toolpack. — manual
- [ ] An old conversation that called a Financial tool (if your local DB has one: `db:studio` → `portal_messages` with a `npv`/`irr`/`technical_indicator` tool call) still opens and renders its blocks. — manual
- [ ] A stored `technical_indicator` chart (a pinned result from before this branch, if one exists locally) shows **"This result can no longer be refreshed."**, and refreshing it is refused with `422 VIZ_WIDGET_NOT_REFRESHABLE`, reason `retired_transform`. — manual

## §8 — Bulk transform evaluates one row at a time (review follow-up)

- [ ] Prompt: **"Add a column payment to loans with PMT(0.06/12, 360, noi)"**. The bulk transform job completes and every row has a payment.
- [ ] Prompt: **"Add a column running_total to cash_flows with the running sum of amount ordered by period"**. The transform is **refused** (`row_set_function`, "computes over many rows … evaluated on one row at a time"); the agent offers a query result instead; no job is created (Jobs list).

## §9 — Error & edge cases

- [ ] Prompt: **"Run `SELECT NPV(-0.99, ARRAY[100000,100000,100000,100000,100000]::float8[])`"** (rate near -100%). Empty result (NULL), no error.
- [ ] Prompt: **"Run `SELECT XIRR(ARRAY[-100, 101]::float8[], ARRAY[DATE '2026-01-01', DATE '2026-01-02'])`"** (flows a day apart). A rate (≈ **36.78**, i.e. 1.01^365 − 1) or empty, never "value out of range".
- [ ] `psql`: `\df platform.*` shows no `SECURITY DEFINER` functions (`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'platform' AND p.prosecdef` is 0). — backend
- [ ] Two orgs: as a second org's member, prompt **"Run `SELECT PERIOD_OF(DATE '2026-05-01', 'campaign_window')`"** while the first org has `campaign_window`: refused as unknown (the set is the other org's). — manual

## Sign-off

- [ ] Every section above verified
- [ ] _date + name_: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/entity/pin ids):
