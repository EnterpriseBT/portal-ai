# Tier pricing cost model

The durable cost/margin model behind the production tier catalog (`packages/core/src/registries/tier-catalog.ts`) — what each tier costs Portals to serve, and the thresholds its price and allocations must clear. Born in #495; **re-run before any repricing** (§7). Decided dollar amounts appear here only as dated snapshots — **Stripe live is the pricing record of truth** (`plus_monthly` / `pro_monthly` lookup keys), never this file or the repo.

Status of this revision (2026-12-13, #1227): the **projection pass**. Prices and caps are set from a best-estimate projection of usage (§3's #1227 inputs) against G1–G4 (§4), because prod has no usage history yet (`ai.usage` is logged from v1.7.0). The inputs are best estimates pending investor review; replace them with measurements in a §7 re-run once prod has traffic. §2 re-verified against prod 2026-12-13.

Earlier revision (2026-09-02): §1–§3 populated from fetched sources and live prod reads; §5 pending the analysis pass; §6 baseline recorded (price amounts recovered from the baked marketing page — direct Stripe confirmation blocked by #496 and the absent live inspection key). All `TODO(source)` markers are resolved: the Stripe baseline is operator-confirmed (§6), and Auth0 is a bounded $0 assumption (§2) pending a dashboard check (billing is not API-readable). §5's analysis can proceed once thresholds are confirmed.

## 1. Vendor rate table

All rates fetched from the official pricing pages on the as-of date. Anthropic model ids must cover the role defaults in `AI_ROLE_SETTINGS` (`apps/api/src/config/ai-models.config.ts`: `claude-sonnet-4-6` for the agent, `claude-opus-4-8` for chart codegen, `claude-haiku-4-5-20251001` for the setup roles) **and every model a tier allows** (`allowedModels` in `packages/core/src/registries/tier-catalog.ts`, #1177) — re-check on every re-run, and re-run whenever prod sets an `AI_MODEL_<ROLE>` (the boot log names each role's resolved model) or a tier's list changes.

| Driver | Unit | USD | Source | As-of |
|---|---|---|---|---|
| Sonnet 4.6 input (agent turns) | 1M tokens | $3.00 | platform.claude.com/docs/en/about-claude/pricing | 2026-09-02 |
| Sonnet 4.6 output | 1M tokens | $15.00 | same | 2026-09-02 |
| Sonnet 4.6 cache read / write (5m) | 1M tokens | $0.30 / $3.75 | same | 2026-09-02 |
| Sonnet 4.6 cache write (1h) | 1M tokens | $6.00 (2× input) | same | 2026-12-07 |
| Opus 4.8 input (`visualize_d3` codegen) | 1M tokens | $5.00 | same | 2026-09-02 |
| Opus 4.8 output | 1M tokens | $25.00 | same | 2026-09-02 |
| Opus 4.8 cache read / write (5m) | 1M tokens | $0.50 / $6.25 | same | 2026-12-07 |
| Opus 4.8 cache write (1h) | 1M tokens | $10.00 (2× input) | same | 2026-12-09 |
| Haiku 4.5 input (setup roles; a Plus/Pro agent choice, #1177) | 1M tokens | $1.00 | same | 2026-12-09 |
| Haiku 4.5 output | 1M tokens | $5.00 | same | 2026-12-09 |
| Haiku 4.5 cache read / write (5m) / write (1h) | 1M tokens | $0.10 / $1.25 / $2.00 | same | 2026-12-09 |
| Tavily basic search (`web_search`) | 1 search = 1 credit | $0.008 | tavily.com/pricing + docs.tavily.com/documentation/api-credits | 2026-09-02 |
| Tavily advanced search | 1 search = 2 credits | $0.016 | same | 2026-09-02 |
| Tavily free tier | credits/mo | 1,000 | tavily.com/pricing | 2026-09-02 |
| Mapbox temporary geocoding (`geocode`/`reverse_geocode`/`bulk_geocode_records`) | 1K requests | $0.75 (first 100K/mo free; $0.60 >500K; $0.45 >1M) | mapbox.com/pricing | 2026-09-02 |
| Stripe US domestic card fee | per successful charge | 2.9% + $0.30 | stripe.com/pricing | 2026-09-02 |

Notes: **Opus 4.8 uses Anthropic's newer tokenizer** (Claude 4.7 and later), which produces about 30% more tokens for the same text than Sonnet 4.6 and Haiku 4.5 (same pricing page, 2026-12-09). The same prompt therefore costs Opus about 5/3 × 1.3 ≈ **2.17×** what it costs Sonnet, not 5/3. Anthropic rates are default global routing (`inference_geo: "us"` would add 1.1×; not set — `apps/api/src/services/ai.service.ts`). Margin math uses the **marginal** Mapbox rate ($0.75/1K) even inside the free 100K — the free tier is shared across all tenants and offers no per-org guarantee.

### Per-unit vendor cost by charged tool (the cost gate's unit → dollars)

| Charged tool | Class | Units | Vendor $ per unit | Basis |
|---|---|---|---|---|
| `web_search` | metered | 1/call | $0.008 — the tool passes no `searchDepth`, so the SDK default **basic** (1 credit) applies, with `includeAnswer: true` (`apps/api/src/tools/web-search.tool.ts:30-33`); re-check if depth or answer pricing changes | Tavily |
| `geocode` / `reverse_geocode` | metered | 1/live call (cache hit = 0) | $0.00075 | Mapbox |
| `bulk_geocode_records` | expensive | 1/newly-geocoded row | $0.00075 | Mapbox |
| `visualize_d3` | expensive | **80/call** (#499 — the measured cost ratio; `VISUALIZE_D3_UNITS_PER_CALL`) | ≈ $0.06/call ⇒ ≈ **$0.00075/unit** *(ratio from the ~6K in / 1.5K out Opus 4.8 estimate; every model call now logs its role, model and tokens as `ai.usage` (#1172) — refine at the next re-run)* | Anthropic Opus |
| `transform_entity_records`, `cluster`, `logistic_regression` | expensive | 1/call | ≈ $0 vendor (own-compute) — the LLM cost of the turn that invokes them is counted in the turn model, not per unit | — |

**Worst-rate per class** (used for ceiling exposure): metered = $0.008/unit (`web_search` basic), expensive = ≈**$0.00075/unit** — uniform since #499 re-united `visualize_d3` at 80 units/call (was ≈$0.06/unit, the 80× spread behind §5 finding 2).

## 2. Fixed monthly cost (prod)

Region us-east-1, on-demand, 730 h/mo. Sizes pinned by `deploy-prod.yml` parameter overrides and **live-verified 2026-09-02** (memory since cut to 4 GB by #1160) via `aws cloudformation describe-stacks` against `portalai-prod-{backend,database,cache}` — all match (Cpu 1024 / Memory 8192 then, 4096 since #1160 / DesiredCount 2; db.t4g.micro / 20 GB / MultiAZ false; cache.t4g.micro / ReplicationEnabled true).

| Item | Size (source) | Rate | $/mo |
|---|---|---|---|
| ECS Fargate ARM64 API tasks | 1 vCPU / 4 GB × **2 tasks** (8 GB until #1160) (`deploy-prod.yml:537` DesiredCount=2; Cpu/Memory `:83-84`) | $0.03238/vCPU-h + $0.00356/GB-h | 68.07 |
| RDS PostgreSQL | db.t4g.micro, 20 GB gp3, **single-AZ** (deliberate deviation recorded at `deploy-prod.yml:131`) | $0.016/h + $0.115/GB-mo | 13.98 |
| ElastiCache Redis | cache.t4g.micro × 2 (ReplicationEnabled=true, Multi-AZ) | $0.016/node-h | 23.36 |
| ALB | 1, fixed hourly (LCU extra, negligible at current traffic) | $0.0225/h | 16.43 |
| NAT Gateway | 1 (`network.yml:93`) | $0.045/h + $0.045/GB | 32.85 + data |
| Bastion EC2 | t4g.nano (`bastion.yml:11`) | ≈ $0.0042/h | 3.07 |
| RDS pre-migration snapshots | the newest 5 `portalai-prod-premigrate-*`, pruned each release (#1160) | $0.095/GB-mo beyond the free backup allowance | ≈ 1 |
| Route 53 | 1 hosted zone | $0.50/zone | 0.50 |
| CloudFront + S3 (app + marketing site) | low traffic | grounded estimate | ≈ 2–5 |
| CloudWatch logs, SES, ECR | misc | estimate | ≈ 3 |
| **Total fixed** | | | **≈ $165/mo** |

Rate sources: aws.amazon.com/fargate/pricing, /elasticloadbalancing/pricing, /route53/pricing; AWS Price List CSVs (AmazonRDS, AmazonEC2 NAT rows effective 2026-08-01, AmazonCloudFront); ElastiCache/S3 page-backing JSONs. All fetched 2026-09-02. Auth0 (prod tenant `portalsai.us.auth0.com`): **$0/mo assumed** — MAU is single-digit (2 orgs), far inside Auth0's free-plan 25K-MAU ceiling, and the plan is not readable via the Management API (billing is dashboard-only; the CLI session here covers only the dev tenant). Even a paid Essentials plan would add ~$35/mo — bounded either way. Confirm in the Auth0 dashboard Billing page at the next §7 re-run.

**Re-verified 2026-12-13 (#1227):** `describe-stacks` on `portalai-prod-{backend,database,cache}` reads Cpu 1024 / Memory 4096 / DesiredCount 2, db.t4g.micro / 20 GB / MultiAZ false, cache.t4g.micro / ReplicationEnabled true: unchanged, so the AWS total stays ≈ $165/mo. Non-AWS fixed spend: Auth0 **$0** (free plan, single-digit MAU; still dashboard-only to confirm), domain registration **≈ $2/mo** (estimate), GitHub **$0** while the repo is public (Actions minutes become a line if it goes private). Usage-billed vendors (Anthropic, Tavily, geocoding) have no fixed fee and sit in §3's variable cost. **Fixed total for G4: ≈ $167/mo.**

How to read the actual per-env split, and the budget and anomaly alerts on this spend: `docs/AWS_CLI_OPS.md` → "Cost alerting and allocation".

Fixed cost is **not** apportioned per org in T1 arithmetic while org count is small (it would dominate any per-org number and produce nonsense at n<50); it enters as a break-even line instead: `orgs × avg(price − variable cost) ≥ $165/mo`. Revisit apportionment at real scale (§7).

## 3. Usage scenarios

**Ledger snapshot (read 2026-09-02, prod, read-only `portalops db psql`):** production is pre-traction — the ledger holds **one org, six charged calls, all in `2026-08`** (`bulk_geocode_records` ×1 = 8 units expensive; `geocode` ×5 = 5 units metered), and `portal_messages` holds 2 rows total. Org base: 2 live orgs (1 `pro` — the only live subscription, plausibly internal — and 1 `standard`). **Every scenario parameter below is therefore an estimate by necessity**; the queries below are the §7 re-run contract, and this paragraph is the durable record of what the ledger said when the first pricing pass ran. Ledger retention (`LEDGER_RETENTION_MONTHS`) time-bounds re-reads:

```sql
-- per period, per tool, per class: calls and units
SELECT period_id, tool_name, cost_class, COUNT(*) AS calls, SUM(units) AS units
FROM tool_usage_ledger GROUP BY 1,2,3 ORDER BY 1,2;
-- org count + per-org monthly units distribution
SELECT period_id, cost_class, COUNT(DISTINCT organization_id) AS orgs,
       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY units) AS p50_units,
       MAX(units) AS max_units
FROM (SELECT period_id, cost_class, organization_id, SUM(units) AS units
      FROM tool_usage_ledger GROUP BY 1,2,3) t GROUP BY 1,2;
```

**Per-turn Sonnet cost** (the unmetered exposure: `stopWhen: [stepCountIs(10), …]` bounds steps *per turn* only, `portal.service.ts:1212`; the tier's `agentTurnsPerDay` bounds turns, #498).

**Measured 2026-12-07 (#1226 smoke walk, local, Playground station, 13 toolpacks).** The agent caches its tools and system prompt for 1h and its settled history for 5m; codegen caches its system prompt for 5m. Tokens are from `ai.usage`; dollars at §1's rates.

| Call | Steps | Uncached in | Cache read | Write 5m | Write 1h | Out | $ |
|---|---|---|---|---|---|---|---|
| Agent, **cold** (first turn on this prefix in an hour) | 2 | 4 | 37,780 | 471 | 37,403 | 62 | **0.239** |
| Agent, warm follow-up | 1 | 3 | 37,780 | 142 | 0 | 19 | 0.012 |
| Agent, warm, after a 6-minute gap | 2 | 4 | 75,355 | 643 | 0 | 59 | 0.026 |
| Agent, warm, chart turn (new portal, same station) | 2 | 4 | 74,806–75,197 | 2,393–2,961 | 0 | 245–295 | 0.035–0.038 |
| `chart_codegen` (Opus 4.8), cold | — | 257 | 0 | 2,003 | 0 | 1,157 | 0.043 |
| `chart_codegen`, warm | — | 328–357 | 2,003 | 0 | 0 | 1,000–1,299 | 0.028–0.035 |

What the walk shows:

- **The prefix is ~37K tokens** (13 toolpacks' schemas plus the system prompt), and it is shared by every portal on a station with the same toolpacks: the second portal's first turn read the first portal's prefix.
- **Before #1226 every turn paid the cold price**: about 78K uncached tokens for a 2-step turn, ≈ **$0.235**. The 2026-09-02 estimate of $0.035 (12K cached + 2K fresh) was never what prod paid.
- **A warm turn costs $0.012–0.04.** A cold turn costs ≈ $0.24, the same as before the fix: the 1h write at 2× costs what one uncached read of the prefix did.
- **Turn cost is therefore a mix:** `turnCost = f × $0.24 + (1 − f) × $0.03`, where `f` is the share of turns that start cold (first turn on a station's prefix in an hour). Interactive sessions keep `f` low; one turn a day per station makes it 1. A `visualize_d3` call adds $0.03–0.04 of codegen ($0.06 when it regenerates once), inside the 80-unit basis in §1.

**#1232 (2026-12-07): a smaller prefix, split so the system prompt is shared.** The system prompt is now two messages. The first, stable part holds no station, org or user data, so it is the same for every station with the same toolpacks (and geocoding setting), and is cached for 1h with the tool block. The second, variable part (this station, the caller, the data listing) is cached with the history. Measured with `npm run measure:agent-prefix` (`count_tokens`, `claude-sonnet-4-6`, all 13 toolpacks, Playground fixture):

| Part | Before #1232 | After #1232 |
|---|---|---|
| Tool block | 29,195 | 25,439 (2,657 of it tool-use overhead no single tool carries) |
| System prompt, stable | 8,840 (one part) | 6,408 |
| System prompt, variable | — | 786 |
| **Prefix** | **38,035** | **32,633** |

The final figures include the column-naming rules that #1232's smoke walk added (each column's `normalizedKey` and `wideColumnName` from `station_context`, never a built name, a geocode target only a geometry column, and `station_context` naming each entity's own key): 231 tokens more than the trimmed 32,402.

Turn costs at §1's rates, modelled on the cold row above (a 2-step turn: the first step writes, the second reads), until a walk measures them in `ai.usage`:

| Turn | Before #1232 | After #1232 |
|---|---|---|
| **Cold**: no turn on this toolpack set in the last hour, anywhere in the deployment | $0.242 (walk: $0.239) | **$0.206** |
| **Station-cold**: first turn on this station or for this user in an hour, the toolpack set warm | $0.076 (the system prompt was per station and user, so its 1h write repeated) | **$0.025** |
| Warm, 1 step | $0.012 | $0.011 |

- **Cold** is now the first turn on a toolpack set in the deployment in an hour, not the first on a station: one org's turn warms the prefix for every station on the same set, its own and other orgs'. The stable part carries no tenant data (#1232's guard).
- A station-cold turn costs about what a warm turn does, so the share of cold turns `f` now counts toolpack sets going cold, not stations.

**Per-model turn cost (#1177, 2026-12-09).** #1177 sized a tier's agent turn cap at the costliest agent model it allows; since #1227 each tier is priced on its model mix instead (below). Until a walk logs Opus and Haiku agent turns in `ai.usage`, their turn costs scale the Sonnet rows above by rate and tokenizer:

| Agent model | Scale vs Sonnet | Cold turn | Warm basis |
|---|---|---|---|
| Sonnet 4.6 (default) | 1 | $0.206 | $0.03 |
| Haiku 4.5 (Plus, Pro) | 1/3 (rates; same tokenizer) | $0.069 | $0.010 |
| Opus 4.8 (Pro) | 5/3 × 1.3 ≈ 2.17 (rates × tokenizer) | **$0.446** | $0.065 |

**#1227 projection inputs (2026-12-13, best estimates pending investor review).** Prod has no usage history to measure (`ai.usage` starts with v1.7.0), so every number here is a stated assumption. Each is one line to change, and a §7 re-run replaces it with a measurement.

- **Cold share** `f = 0.2`: a session of about five turns starts cold at today's traffic. Since #1232 the cache is shared across the deployment, so `f` falls as traffic grows; 0.2 is the conservative end.
- **Turn cost** `turnCost(model) = f × cold + (1 − f) × warm` with §3's per-model table: Sonnet **$0.0652**, Haiku **$0.0218**, Opus **$0.1412**.
- **Agent model mix** (platform-account turns): standard 100% Sonnet; plus 80% Sonnet, 20% Haiku; pro 70% Sonnet, 15% Haiku, 15% Opus. Blended turn: standard **$0.0652**, plus **$0.0565**, pro **$0.0701**.
- **Bring-your-own turns** (an org's own provider account, #1181) cost the platform nothing and skip the daily cap. They are left out of the cost as margin upside, not priced as a discount.
- **Profiles** (agent turns per org a month) and the share of a tier's orgs on each:

  | Profile | Share | standard | plus | pro |
  |---|---|---|---|---|
  | Typical | 75% | 100 | 300 | 800 |
  | Heavy | 20% | 400 | 1,200 | 3,000 |
  | At cap (daily cap × 22 working days) | 5% | 550 | 1,650 | 4,400 |

- **Gated tools:** typical $0.35 / $1.00 / $5.00 a month (the 2026-09-02 expected values); heavy and at-cap three times that.
- **Resulting cost per org a month:**

  | Tier | Typical | Heavy | At cap | **Mix cost** (75/20/5) |
  |---|---|---|---|---|
  | standard | $6.87 | $27.13 | $36.91 | **$12.42** |
  | plus | $17.96 | $70.82 | $96.26 | **$32.44** |
  | pro | $61.07 | $225.27 | $323.40 | **$107.03** |

Scenario parameters (2026-09-02 pass, **superseded by the #1227 inputs above** — **all estimates**; the ledger is pre-traction, so "expected" is a stated assumption about a plausibly-active org of each tier's kind, not a measurement):

| Parameter (per org / mo) | standard | plus | pro | heavy multiplier |
|---|---|---|---|---|
| Agent turns, expected | 100 | 130 | 400 | heavy: 600 / 2,000 / 6,000 |
| Gated-tool cost, expected (mixed) | $0.35 | $1.00 | $5.00 | heavy: allocation ceiling × worst-rate |
| Expected turn cost basis | $0.035 | $0.035 | $0.035 | heavy turns costed at $0.08 |

## 4. Formulas & thresholds

**Gates since #1227 (2026-12-13).** Raising the caps significantly makes T2's all-cold ceiling unpassable at any sane price (that case needs an adversary rotating toolpack sets so no turn hits a warm cache). G1–G4 price for profit across a tier's orgs and still bound what one org can cost:

```
netRevenue(price) = 0.971 × price − 0.30                          (Stripe fee)
mixCost(tier)     = Σ_profile share × (turns × blendedTurn + tools)  (§3 #1227)
atCapCost(tier)   = cap × 22 × blendedTurn + 3 × tools
```

- **G1** margin across the mix: `(netRevenue − mixCost) / netRevenue ≥ 0.70` per paid tier. 70% rather than 80%: classic-SaaS margins are rare for products whose core loop is model calls.
- **G2** bounded per-org cost: `atCapCost ≤ 2 × price` per paid tier, at `f = 0.2`. G2 does **not** bound the adversarial case: an org that rotates toolpack sets so every turn misses the cache, on its costliest model, at its daily cap, costs far more (Pro on Opus: 200 × 30 × $0.446 ≈ **$2,676/mo**, about 7× its price; under #498's 26-a-day cap it was ≈ $350). That exposure is accepted (#1227 code review, 2026-12-13) rather than priced: it takes deliberate cache-busting, and the caps stay generous. It is watched instead: §7's per-org query surfaces an org whose platform-account agent cost runs far above its price, and abuse is handled case by case.
- **G3** free-tier acquisition budget: `mixCost(standard) ≤ $13/org/mo`.
- **G4** break-even: `Σ_paid (netRevenue − mixCost) ≥ fixed (§2) + N_standard × mixCost(standard)`.
- **Price rule:** each paid price is the smallest whole-dollar amount ending in 9 that passes G1 (G2 has room at that price).
- T4 (custom-deal floor) stands as below.

T1–T3 below are the 2026-09-02 gates, kept as the record of the earlier passes.


```
variableCost(tier, scenario) = turns × turnCost                        (LLM, unmetered)
                             + Σ_class units(scenario) × mixRate(class) (gated tools)
expectedCost(tier) = variableCost(tier, expected)
ceilingCost(tier)  = variableCost(tier, heavy) with gated classes at allocation ceiling × worst-rate
netRevenue(price)  = price − (0.029 × price + 0.30)                    (Stripe fee)
```

Thresholds (**confirmed by the operator 2026-09-02**, as proposed in the spec):

- **T1** margin floor: `netRevenue(price) ≥ expectedCost / (1 − 0.80)`… stated precisely: `(netRevenue − expectedCost) / netRevenue ≥ 0.80` per paid tier.
- **T2** ceiling exposure: `ceilingCost(tier) ≤ 2 × price` per paid tier.
- **T3** free-tier CAC budget: `expectedCost(standard) ≤ $5/org/mo`; if the stated heavy worst case exceeds **$25/org/mo**, the un-charged agent-turn rate-ceiling follow-up ticket must be filed at close-out.
- **T4** custom-deal floor: no org-scoped custom tier is quoted below `variableCost(negotiated allocations, heavy) + a stated fixed-cost share`.
- Break-even line (fixed costs): `payingOrgs × avg(netRevenue − expectedCost) ≥ $165/mo` (§2).

## 5. Per-tier results

> **#1227 projection (2026-12-13), the current prices.** Caps 25 / 75 / 200 a day and 5 / 10 / 20 a minute; inputs from §3's #1227 block.
>
> | Tier | Price | netRevenue | Mix cost | **G1** margin (≥ 70%) | At-cap cost | **G2** (≤ 2× price) | G3 (≤ $13) |
> |---|---|---|---|---|---|---|---|
> | standard | free | — | $12.42 | — | $36.91 | — | **pass** |
> | plus | **$119** | $115.25 | $32.44 | **71.8% pass** (floor $112) | $96.26 | **0.81× pass** | — |
> | pro | **$369** | $358.00 | $107.03 | **70.1% pass** (floor $368) | $323.40 | **0.88× pass** | — |
> | enterprise | contact | — | per deal (T4) | — | unlimited | — | — |
>
> **G4:** a Plus org contributes $82.81 a month and a Pro org $250.97. Fixed cost ($167) plus ten free orgs ($124) needs about **3.5 Plus-equivalents** (or 1.2 Pro). Pro sits on its G1 floor: any input that raises its mix cost (a larger heavy share, more Opus) moves its price first.

### Earlier passes (2026-09-02 → 2026-12-09)


Computed at the **proposed** prices and allocations in §6 (netRevenue: $29 → $27.86; $99 → $95.83). Three structural findings frame the table:

> **#1226 / #1232 re-run (2026-12-07), turn cost from §3.** `turnCost = f × $0.206 + (1 − f) × $0.03` (#1226 used a $0.24 cold turn), so `f = 0.1` gives $0.0476 and `f = 0.2` gives $0.0652. Expected uses §3's turns and gated-tool costs; the ceiling uses #498's turn caps × 30 days, with every turn cold ($0.206), plus #499's tool ceilings. The warm turn stays at the walk's $0.03 basis.
>
> | Tier | expectedCost (f = 0.1 / 0.2) | Margin @ expected | ceiling (all cold) | T1 (80%) | T2 (≤ 2× price) | T3 |
> |---|---|---|---|---|---|---|
> | standard | $5.11 / $6.87 | — | 9×30×0.206 + 4.08 = **$59.7** | — | — | expected **fails** $5 (by $0.11 at f = 0.1); worst over $25 |
> | plus ($29) | $7.19 / $9.48 | 74.2% / 66.0% | 13×30×0.206 + 25.50 = **$105.8** | **fail** | **fail** (> $58) | — |
> | pro ($99) | $24.04 / $31.08 | 74.9% / 67.6% | 26×30×0.206 + 135 = **$295.7** | **fail** | **fail** (> $198) | — |
>
> At #1226's $0.24 the same rows were $5.45 / $7.55, $7.63 / $10.36 (72.6% / 62.8%) and $25.40 / $33.80 (73.5% / 64.7%), with ceilings $68.9, $119.1 and $322.2. T1 holds for plus once `f` ≤ 0.03 (it needed 0.02). These failures are not caused by #1226: before it, every turn cost the cold price, so the 2026-09-02 pass understated turn cost about 7×. Since #1232 `f` counts toolpack sets going cold rather than stations (§3), so an active deployment keeps it low, but the all-cold ceiling stays the bound for a deployment with little traffic. The remaining levers are the turn caps and the prices, each a decision for its own ticket (§6).

> **#1177 re-run (2026-12-09), each tier at its costliest allowed agent model.** Allowed agent models: `standard` Sonnet (the default only); `plus` Sonnet + Haiku; `pro` Sonnet + Haiku + Opus; `enterprise` all three (unlimited caps, per deal). Caps unchanged (9 / 13 / 26 / unlimited); turn cost from §3's per-model table, expected at §3's turns, `f` = 0.1 / 0.2, ceiling all cold. Haiku is cheaper than the default, so it moves no tier's numbers.
>
> | Tier | Costliest agent model | expectedCost (f = 0.1 / 0.2) | Margin @ expected | ceiling (all cold) | T1 (80%) | T2 (≤ 2× price) | T3 |
> |---|---|---|---|---|---|---|---|
> | standard | Sonnet | $5.11 / $6.87 | — | $59.7 | — | — | unchanged: expected **fails** $5 by $0.11; worst over $25 |
> | plus ($29) | Sonnet | $7.19 / $9.48 | 74.2% / 66.0% | $105.8 | **fail** | **fail** (> $58) | — |
> | pro ($99) | **Opus** | $46.25 / $61.51 | 51.7% / 35.8% | 26×30×0.446 + 135 = **$483.1** | **fail** | **fail** (> $198) | — |
>
> Standard and plus are #1226/#1232's rows: their costliest agent model is still the Sonnet default. Opus on Pro roughly doubles its expected cost and lifts its ceiling from $295.7 to $483.1. At a 26/day cap, Pro needs about **$242/mo** to pass T2 (and about $239 for T1 at f = 0.1). The levers are the ones the issue names: Pro's price (**#1227**, in Stripe) or dropping Opus from Pro's `agent` list (a catalog edit + `tier apply`), never a lower cap. The epic's prod release takes one of them first.

> **#498 update (2026-09-03):** the loop is no longer unbounded — every self-serve tier now carries an un-charged send ceiling (`agentTurnsPerMin`/`agentTurnsPerDay`: 3/9 standard, 5/13 plus, 10/26 pro; enterprise null). Bounded heavy-LLM terms at $0.08/turn: standard 9×30×0.08 = **$21.60** (+ gated tools ≈ $4.1 ⇒ worst ≈ **$25.7**, a hair over the $25 T3 budget — accepted and stated, one catalog number from strict-under); plus 13×30×0.08 = $31.20 + $25.50 ⇒ **$56.7 ≤ $58 (T2 pass)**; pro 26×30×0.08 = $62.40 + $135 ⇒ **$197.4 ≤ $198 (T2 pass)**. Findings 1–3 below are preserved as the record of the pre-#498 state.

1. **The unmetered agent loop, not tool spend, is the margin driver.** At $0.035/turn, LLM cost alone consumes a paid tier's entire net revenue at ≈ **800 turns/mo (plus @ $29)** and ≈ **2,750 turns/mo (pro @ $99)** — ordinary active-team volumes, not abuse. At the *current* prices the zero-margin points are 520 ($19) and 1,350 ($49) turns. T1's 80%-margin bar holds only below ≈ **160 (plus)** / **460 (pro)** turns+tools per month. Margin is therefore a function of an unbounded variable until a per-org turn ceiling exists.
2. **T2's adversarial ceiling cannot pass at any defensible price this pass**, because the `expensive` class prices two tools 80× apart per unit: `visualize_d3` at 1 unit/call (≈$0.06 vendor) shares a class with bulk-geocode rows (≈$0.00075). 20,000 pro units spent adversarially on d3 = ~$1,200. Geocode-friendly allocations and a d3-proof ceiling are irreconcilable **within this ticket's levers** (allocations/prices only — `resolveCallCost`/`perToolCaps` are enforcement code, out of scope). Closure path: the two follow-ups in §6, with post-follow-up ceilings computed below.
3. **T3's worst-case trigger fires**: a heavy free org models at ≈ $53/mo (600 turns × $0.08 + $4 metered + $0.075 expensive post-re-unit) > $25 — the un-charged agent-turn rate-ceiling follow-up is **mandatory** at close-out.

| Tier | Price (proposed) | expectedCost | Margin @ expected | ceiling (adversarial, today) | ceiling (post-follow-ups) | T1 | T2 | T3 |
|---|---|---|---|---|---|---|---|---|
| standard | free | $3.85 | — | $58 | ≈ $25 (turn ceiling ~260/mo) | — | — | expected **pass** ($3.85 ≤ $5); worst-case **trigger fires** |
| plus | **$29** | $5.55 | **80.1% pass** | $304 → **fail** | $58 budget → turn ceiling ~400/mo | pass | fail today / closes with follow-ups | — |
| pro | **$99** | $19.00 | **80.2% pass** | $1,800 → **fail** | $198 budget → turn ceiling ~790/mo | pass | fail today / closes with follow-ups | — |
| enterprise | contact | per deal | — | unbounded by design (#241 custom tiers carry negotiated numbers) | — | — | — | — |
| demo (#511) | — (internal) | $0 | n/a | unlimited (all allocations null) | all built-in + custom toolpacks | — | — | standing custom tier for demo orgs (#507; one org per demo since #1035, `demo create --tier demo`), not sold |

The **`demo`** tier is a standing custom tier (#241 pattern), never in the declarative catalog and never converged by `tier apply`. It carries no Stripe price (`cta contact`), unlimited allocations, and every toolpack, so a presenter never hits a quota or a checkout CTA. In app-dev/prod it is org-scoped to the demo org; locally it is created unscoped-but-non-public by `portalops local provision` — either way it is excluded from `GET /api/public/site-config`. See `docs/DEMO_ORG.runbook.md`.

T1's "pass" is exactly as strong as the expected-turn assumption (130/400) — the sensitivity in finding 1 is the honest statement. **Break-even on fixed costs (~$185/mo): ≈ 3 paying orgs at the proposed prices** (e.g. 2 pro + 1 plus nets ≈ $176/mo margin at expected usage; 3 pro clears it).

## 6. Decision record

> Amounts below are a **dated snapshot; Stripe live is authoritative.** Re-run this model (§7) before any repricing.

- **Baseline (pre-decision), 2026-09-02:** **Plus $19/mo · Pro $49/mo** — confirmed by the operator against the Stripe live account (2026-09-02), matching the statically-baked `www.portalsai.io/pricing`. (The live `GET /api/public/site-config` currently 500s — **#496** — which blocks this ticket's rollout verification until fixed.) Prod DB: both paid tier rows carry a `stripe_price_id`; **live subscriptions: 1** (`organizations.stripe_subscription_id`, the internal `pro` org).
- **Decided amounts + allocations (2026-09-02 — operator-confirmed at the slice-2 gate):**

  | Tier | Price | metered (units / rpm) | expensive (units / rpm) | Entitlements |
  |---|---|---|---|---|
  | standard | free (unchanged) | 500 / 10 (unchanged) | 100 / 2 (unchanged) | **+ `entity_management`** |
  | plus | **$29** (from $19) | **3,000** / 60 (from 5,000) | 2,000 / 10 (unchanged) | **+ `regression`, `financial`** (all packs except visualize/gis) |
  | pro | **$99** (from $49) | **15,000** / 120 (from 50,000) | 20,000 / 30 (unchanged) | unchanged |
  | enterprise | contact (unchanged) | unlimited (unchanged) | unlimited (unchanged) | unchanged |

  Rationale: prices are value-anchored on the org-level (multi-user, pre-#198-seats) ladder and sized so the 80%-margin bar survives a realistically active org (§5 finding 1); with exactly **one live subscriber (internal)**, repricing now is churn-free — the cheapest moment it will ever have. The metered cuts trim pure adversarial surface (all-`web_search` ceilings of $40/$400 → $24/$120) while staying far above observed usage (5 geocode calls, ever) and any plausible team month (3,000 ≈ 100 searches/day); expensive allocations stay geocode-sized on purpose — their adversarial exposure closes via the re-unit follow-up, not by making bulk geocoding unusable. Entitlements (operator decisions, 2026-09-02): **`entity_management` added to `standard`**, and **`regression` + `financial` added to `plus`** — both margin-neutral (the packs' tools are `free`-class pure/own-compute; `logistic_regression` and `transform_entity_records` are expensive-class but vendor-$0, consuming allocation only). The upgrade story: free = query/search/record-editing; Plus = analytics depth (statistics, regression, financial) + 6×/20× credits; **Pro's exclusives = `visualize`, `gis`, and custom toolpacks** + 5×/10× credits over Plus. Copy synced: the glossary "Plan Entitlement" example now illustrates gating with `gis` (Pro+) instead of the now-universal `entity_management`.

- **Executed in Stripe live, 2026-09-02:** `plus_monthly` = **$29.00** via in-place amount edit on the existing price (`price_1U4rmx…2n2mVybz` — permitted because it had zero subscriptions; the id is unchanged, so the prod `tiers.stripe_price_id` for plus needs no convergence). `pro_monthly` = **$99.00** on a **new** price (`price_1UBO0K…E2SUhfIE`, lookup key transferred); the old $49 price (`price_1U4rmw…BtxJQF6r`) stays active and keyless as the rollback target, carrying the one grandfathered subscription. Known window: until PR #497 merges and `tier apply --env prod` converges the pro row onto the new id, a new Pro checkout would still charge $49 (the DB row points at the old price) — acceptable at current traffic, close it promptly.
- **Update (2026-12-22, #1370):** the `financial` pack is retired. Its maths (NPV, IRR, loan payments, depreciation, bonds) became SQL functions in `sql_query` on every tier, and its dataset tools became SQL patterns, so Plus no longer lists it. Tier rows lose it through migration `0167` and `tier apply`.
- **Grandfather posture:** grandfather via lookup-key transfer (spec D4), executed as above. Subscriber count at execution: **1, internal**, verified still attached to the $49 price post-transfer. Expected side effect: its future webhook events log "unmapped Stripe price; keeping the org's current tier" once tier apply moves the pro row — correct behavior, not a regression.
- **Structural verdicts (2026-09-02):**
  - **Un-charged per-org agent-turn rate ceiling** — **implemented (#498, 2026-09-03):** `agentTurnsPerMin`/`agentTurnsPerDay` tier fields (3/9, 5/13, 10/26; enterprise null — monthly-equivalents 270/390/780 ≈ the budgeted 260/400/790), gated at the message POST before anything is written; deny is un-charged, never mid-turn, fail-open on infra loss. T2 flips to pass on both paid tiers; T3's worst case lands at ≈$25.7 vs the $25 budget (stated, accepted; standard→8/day is the strict-under lever).
  - **Re-unit `visualize_d3`** — **implemented (#499, 2026-09-03):** `registerCostResolver("visualize_d3", () => 80)` at tool build; `perToolCaps` stays inert (rejected — new enforcement machinery for the same outcome). Gated-tool adversarial ceilings recompute at $0.00075/unit: standard ≈ $4.08, plus ≈ $25.50, pro ≈ **$135** (vs $1,800) — **inside 2× price for the tool term**; T2's remaining gap is solely the unbounded LLM-turn term, which closes with #498's turn ceiling.
  - **Annual prices** — **rejected(premature):** one subscriber; checkout/site-config/plan cards assume one price per tier, so annual is real plumbing for zero retention benefit today. Revisit at ≥20 paying orgs.
  - **Top-up credit packs** — **rejected(premature):** hard-deny + the upgrade ladder is sufficient until quota denials actually appear in the ledger. Revisit on first organic `TOOL_USAGE_QUOTA_EXCEEDED` from a paying org.
  - **Per-seat pricing** — out of scope here (#198 RBAC), but noted as the durable fix: LLM cost scales with users, and org-flat pricing cannot track it forever.
- **Agent prompt caching (#1226, 2026-12-07):** caps and prices **unchanged; revisit in a separate ticket** with §5's #1226 re-run as its input. That ticket weighs the turn caps and the prices against T1–T3. #1232 (2026-12-07) shrank the prefix from 38,035 to 32,633 tokens and shared its system prompt across stations: a cold turn is now ≈ $0.206 and a station-cold one ≈ $0.025 (§3).
- **Tier AI models (#1177, 2026-12-09):** model choice is a tier entitlement (`allowedModels`). Each role's default is on every tier; `plus` adds Haiku for the agent, `pro` adds Haiku and Opus, `enterprise` lists every SaaS model on every role. Caps **unchanged**: a turn is a turn whichever model answers, and caps stay generous. Pro at Opus fails T1/T2 at $99 (§5's #1177 re-run); #1227 prices it, or the release trims Pro's list.
- **Re-price on projected cost (#1227, 2026-12-13):** caps **5/25 · 10/75 · 20/200** a minute/day (standard · plus · pro; enterprise unlimited), raised because the daily cap is the limit users hit most. Prices **Plus $119** (from $29) and **Pro $369** (from $99), set by §4's price rule on §3's #1227 projection against G1–G4, which replace T1–T3. The model mix prices each tier (no longer the costliest model), a turn is a turn whichever model answers, and bring-your-own turns are margin upside. Current subscribers move to the new price at their next renewal (`proration_behavior=none`); this reverses the 2026-09-02 grandfather posture. **The projection's inputs are best estimates pending investor review.** Stripe execution per env: recorded below as each env is done.
  - **local (2026-12-13, Stripe test sandbox `acct_1TtUgjLd42yOuJ6V`, via the Stripe CLI):** `plus_monthly` → `price_1Um4TfLd42yOuJ6VbROtXBYi` ($119), `pro_monthly` → `price_1Um4TgLd42yOuJ6VaL4Yr9TZ` ($369), both with `transfer_lookup_key`; the $29 and $99 prices stay active without keys. The one active test subscription (Pro) moved to $369 with `proration_behavior=none`. No billing portal configuration exists there (plan switches go through the API, #260). `portalops tier apply --env local` wrote the caps and price ids; Settings → Billing shows the new caps and prices.
  - **app-dev (2026-12-13, Stripe sandbox `acct_1TtUgoLKUJkEyCTp`):** `plus_monthly` → `price_1Um4jdLKUJkEyCTpfBHDlBTk` ($119), `pro_monthly` → `price_1Um4jdLKUJkEyCTpGlYuSaoA` ($369), from $19 / $49 (app-dev never had the 2026-09-02 move). No active subscriptions; the default portal configuration lists no products. `tier apply --env app-dev --yes`; the re-dry-run is all noop and `GET /api/public/site-config` returns 11900 / 36900.
  - **prod (2026-12-13, live `acct_1TtUgjLd42yOuJ6V`), done ahead of the release:** caps are tier data, so `tier apply` from `main`'s catalog sets them without a deploy, and v1.7.0 enforces what the table holds. `plus_monthly` → `price_1Um4syLd42yOuJ6VJ3KwWl7C` ($119), `pro_monthly` → `price_1Um4szLd42yOuJ6VddX6okhj` ($369), from $29 / $99. One active live subscription, `sub_1U5tHNLd42yOuJ6Vau8UJQfN` (internal, the grandfathered $49 Pro), stays on its price. The default portal configuration lists no products. `tier apply --env prod --yes --confirm-prod`; the re-dry-run is all noop, `site-config` returns 11900 / 36900, and `Deploy Site (prod)` rebuilt `/pricing/` with $119 / $369. The checklist below is kept for the next re-price.
  - **Prod re-price checklist (for the next re-price, run by the operator):**
    1. Confirm the release is live (`/api/health` reports its build) — the catalog's caps must be deployed before `tier apply`.
    2. Read live state: `stripe prices list --lookup-keys plus_monthly --lookup-keys pro_monthly --live`, active subscriptions per price, and `stripe billing_portal configurations list --live` (whether any configuration lists products for plan switches).
    3. Create the live prices: `stripe prices create --live --product <Plus product> --unit-amount 11900 --currency usd -d "recurring[interval]=month" --lookup-key plus_monthly --transfer-lookup-key true`, and the same for Pro at 36900 with `pro_monthly`.
    4. If step 2 found a portal configuration listing products, add the two new prices to it.
    5. `npx portalops tier apply --env prod --dry-run` (expect: the three caps and two price ids, nothing else), then `--yes --confirm-prod`. Run it straight after step 3, so Billing never shows a moved key with an old price id.
    6. No live subscriptions exist as of 2026-12-13. If any exists at release, email the subscriber the new price first and move it only at the first renewal at least 30 days after that notice (a subscription schedule), not with an immediate update. Otherwise skip to step 7. Move each active live subscription: `stripe subscriptions update <sub> --live -d "items[0][id]=<item>" -d "items[0][price]=<new price>" -d proration_behavior=none`; read it back (price and unchanged period end).
    7. Check Settings → Billing on prod: 5/25, 10/75 and 20/200 turns, $119 and $369.
    8. Rebuild the marketing site so its pricing page reads the new amounts from `GET /api/public/site-config`.
    9. Record the live price ids and subscriptions moved here.
- **T4 custom-deal floor:** quote ≥ heavy-scenario variable cost at the negotiated allocations **+ $20/mo fixed share**, computed from this model at deal time.
- **`rbac_management` pack entitlement (2026-09-23, #629):** the new RBAC-admin toolpack is **baseline on every tier** (added to `standard` + `plus`; `pro`/`enterprise` include it via the all-packs spread). Margin-neutral — every tool is `free`-class and touches no vendor cost. It is not gated by tier *availability* because member-role assignment and object sharing (two of its tools) are not custom-RBAC features and must work on every tier, mirroring the app UI; the custom-RBAC-authoring tools (policy/role/group) self-gate on the separate **`customRbac` entitlement** (enterprise-only today) at the service layer, returning a surfaced `TOOL_PERMISSION_DENIED` on tiers without it. So pack availability ≠ operation entitlement here — deliberately.

## 7. Re-run procedure

Re-run before any repricing, on a vendor rate change, or quarterly while usage is growing:

1. **Vendor rates (§1):** re-fetch the four pricing pages; re-check the role defaults in `AI_ROLE_SETTINGS` (`config/ai-models.config.ts`) and any `AI_MODEL_<ROLE>` prod sets — a model change moves the turn cost silently.
   **Tier models (#1177, #1227):** list each tier's `allowedModels` (`tier-catalog.ts`) and price each tier's `agent` model mix (§3's #1227 block; #1177 priced the costliest model) (§3's per-model table; re-check each model's tokenizer). A model joins a tier's list only after it's priced here: a new catalog model reaches no tier until a catalog PR lists it and `tier apply` runs. Where `ai.usage` holds agent turns on a non-default model (role `agent`, its `modelId`), replace the scaled estimate with the measured cost.
2. **Fixed costs (§2):** `aws login --remote`, then `aws cloudformation describe-stacks --stack-name portalai-prod-{backend,database,cache}` for live sizes; re-price via the cited AWS sources.
3. **Usage (§3):** re-run the two ledger queries against prod (`portalops db psql --env prod`, read-only) and re-snapshot; pull actual Anthropic/Tavily/Mapbox spend from their consoles as the ground-truth cross-check of the turn-cost estimate. Re-measure the agent's prefix with `npm run measure:agent-prefix` (`apps/api`) and re-model §3's #1232 turn costs from it.
   **Agent turns (#1227):** measure `f`, turns per org and the model mix from `ai.usage` with a Logs Insights query on `/ecs/portalai-api-prod` over the last 30 days, then replace §3's #1227 inputs with what it shows:
   ```
   filter event = "ai.usage" and role = "agent" and account = "platform"
   | stats count(*) as turns, sum(cacheWrite1hTokens > 20000) as cold,
           count_distinct(organizationId) as orgs by modelId
   ```
   **Per-org cost watch (#1227):** the same filter, `stats count(*) as turns, sum(cacheWrite1hTokens > 20000) as cold by organizationId, modelId`, priced at §3's per-model rates, flags any org whose platform-account agent cost runs above its tier price. That is the abuse signal G2 leaves to monitoring.
   A cold turn writes the whole prefix (`cacheWrite1hTokens` ≈ 32K since #1232); a station-cold turn writes only the variable system prompt (under 20K); a warm turn writes no 1h tokens. Per-org turn counts (`stats count(*) by organizationId`) give the profile shares.
4. **Stripe baseline (§6):** read-only inspection key; current prices + subscription counts per price.
5. Recompute §5 against the standing thresholds; a failed threshold moves price or allocation (catalog PR + `portalops tier apply --env prod --yes --confirm-prod` + Billing-Portal allow-list + vendor caps — full rollout order in `docs/TIER_PRICING_MARGIN.spec.md` §Rollout, which outlives this note as PR history if swept).
