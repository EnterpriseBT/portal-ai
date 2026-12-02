# AWS cost alerting and per-env cost visibility — Discovery

**Issue:** [EnterpriseBT/portal-ai#1160](https://github.com/EnterpriseBT/portal-ai/issues/1160)

**Why this exists.** AWS spend rose from about $103/mo in June to $420 in November, and nothing told anyone. No stack carries a cost-allocation tag, so Cost Explorer can't say what app-dev costs against prod. About 60% of the bill is fixed per-env cost (NAT, ALB, cache, database, task floor) paid whether anyone uses the app or not, so app-dev costs roughly what prod does.

This is the work that makes spend visible per environment, alerts on drift, and removes the fixed costs that buy nothing.

All figures below come from a live read of the account on 2026-12-01 (Cost Explorer for November, CloudWatch for the last 14–30 days, resource inventory). Unit prices are us-east-1 list prices over a 720-hour month.

## The current shape

### Where November's $420 went

| Line | $/mo | What it is |
|---|---|---|
| Fargate (ARM) | 109.88 | 2.5 vCPU + 20 GB continuously: prod 2 × (1 vCPU, 8 GB), dev 1 × (0.5 vCPU, 4 GB) |
| ACM exportable certs | 86.00 | A non-PortalsAI site's wildcard cert. Reissued non-exportable on 2026-12-01; $0 from renewal |
| NAT gateway hours | 64.80 | One NAT per env (`network.yml:84-100`). Only 1.9 GB (dev) and 3.6 GB (prod) leave through them in 30 days |
| ElastiCache | 34.56 | 3 × `cache.t4g.micro`: prod replicated (2), dev single (1) |
| ALB hours | 32.40 | One internet-facing ALB per env |
| RDS | 34.39 | 2 × `db.t4g.micro` ($23.04), gp3 storage, and $6.75 of backup storage beyond the free allowance |
| Public IPv4 | 21.61 | 6 addresses: 2 NAT EIPs + 2 per ALB |
| Secrets Manager | 14.54 | 35 `portalai/*` secrets from `portalops vars` + 2 RDS-managed |
| Bastions | 6.05 | 2 × `t4g.nano` in private subnets, reached through SSM |
| Tax, KMS, Route 53 | 12.76 | |

The December run rate without the certificate is about **$334/mo**. The existing console budget forecasts $346.

### Alerting that already exists

The issue says no budget or anomaly monitor exists. Both do, created in the console and outside any template:

| Resource | Setting | Why it didn't help |
|---|---|---|
| Budget "My Monthly Cost Budget" | $100/mo; email at 85% and 100% actual, 100% forecast | Spend has been far above $100 since summer, so it is permanently in alarm. A constant alarm reads as noise. |
| Anomaly monitor "Default-Services-Monitor" | SERVICE dimension; daily email when impact is ≥ $100 **and** ≥ 40% | November's certificate charge was $86, under the $100 floor, so it never fired. |

AWS allows **one** SERVICE-dimension anomaly monitor per account, so a template can't add a second one beside the console monitor.

### How stacks deploy

| Stack | Deploy site | Note |
|---|---|---|
| `portalai-{env}-network`, `-database`, `-bastion`, `-cache`, `-frontend` | `deploy-dev.yml:80-200`, `deploy-prod.yml:149-216` | `aws cloudformation deploy`, no `--tags` anywhere |
| `portalai-{env}-backend` | Twice per run: `deploy-dev.yml:244-266` and `:643-653`; `deploy-prod.yml:249-284` and `:670-683` | Every call must repeat the stack tags |
| `portalai-{env}-site` | `deploy-dev.yml:205-219` and the reusable `deploy-static-site.yml:143-160` | Dev's site stack deploys from two places |
| `portalai-dev-dns-certs`, `portalai-dns-email`, `portalai-demo-toolpack` | `deploy-dev.yml:88-160` | Shared by both envs |
| `portalai-iam` | Manual, by an admin (`iam.yml:1-13`, `docs/AWS_CLI_OPS.md:21,69`) | |

- **Tags on every call.** `aws cloudformation deploy` doesn't keep tags from an earlier deploy, so every invocation must pass `--tags`, or that deploy can remove them.
- **Deploy-role tagging gaps.** The infra roles may tag CloudFormation stacks, EC2, ELB, ACM, KMS, Logs, S3 and IAM roles (`iam.yml:645-666`).
- **Missing actions.** The roles have no `elasticache:*` at all, no CloudFront tagging, and RDS tagging only inside the prod snapshot statement (`iam.yml:875-881`). Stack tags propagate to every resource, so the first tagged deploy of the cache, database, frontend and site stacks would fail with AccessDenied.
- **Fargate cost needs task tags.** A task carries a tag only if the ECS service propagates it (`PropagateTags`). The service in `backend.yml` doesn't, so tasks stay untagged.
- **Secrets aren't stack resources.** They are created by `portalops vars` (`packages/devops-cli/src/catalog.ts:44-85`), so stack tags never reach them.

### Sizing facts that bound the options

- **Task size.** `Cpu` and `Memory` are explicit per env (`deploy-dev.yml:252-253`: 512/4096; `deploy-prod.yml:268-269`: 1024/8192). `Memory` must be a `NodeHeapByMemory` key (`backend.yml:104-130`), since the Node heap is set to about 85% of it.
- **Observed peaks over 14 days.**

  | Env | Memory peak | CPU peak | CPU average |
  |---|---|---|---|
  | prod | 2.2% of 8 GB | 53% of 1 vCPU | 0.1% |
  | dev | 6.9% of 4 GB | 100% of 0.5 vCPU | 0.4% |
- **Network.** Tasks run in private subnets with `AssignPublicIp: DISABLED` (`backend.yml:698-705`), behind the NAT. There are no VPC endpoints.
- **Outbound calls.** The API calls Anthropic, Auth0, Stripe, Tavily, the geocoder, Google and Microsoft, so tasks need general internet egress.
- **Pre-migration snapshots.** Prod snapshots the database before every migration (`deploy-prod.yml:602-609`) and never prunes. There are 22 manual snapshots from 2026-08-18 to 2026-11-26, and that is where the charged backup storage comes from.
- **Guards.** `deploy-parity.test.ts` requires replicated Redis, backup retention ≥ 14 and explicit `MultiAZ` for prod (`:303-324`). It also requires explicit `Cpu`/`Memory` (`:917-960`), `Environment=prod` in every deploy-prod chunk (`:280-293`), and no comment lines inside continued arguments (`:1172-1218`).

## The design space

### Decision 1 — How the cost alerting is deployed

- **A.** A new `cost.yml` deployed from `deploy-prod.yml`. That would need `budgets:*`, `ce:*` and `sns:*` on the prod deploy role, put the email address in CI, and break the `Environment=prod` parity rule.
- **B.** A new `cost.yml` applied by an admin once per account, the way `portalai-iam` is. The email is a `--parameter-overrides` value typed at deploy time.
- **C.** Keep the console resources and adjust them by hand.

| | A | B | C |
|---|---|---|---|
| Reviewable in git | Yes | Yes | No |
| Deploy role widened | Yes | No | No |
| Email kept out of the repo and CI | Partly (a CI secret) | Yes | Yes |
| Drift | Low | Low; changes are rare | High (how we got here) |

**Lean: B.** It matches how `portalai-iam` is run, keeps the deploy roles narrow, and the stack changes only when a threshold does.

### Decision 2 — What replaces the console alerting

The single-monitor limit means the console SERVICE monitor must go before the template can create its own. Options for the anomaly side:

- **A.** Delete the console monitor and subscription, and have `cost.yml` create a SERVICE monitor plus an `IMMEDIATE` subscription to SNS. Thresholds: impact ≥ $20 **or** ≥ 40%.
- **B.** A CUSTOM monitor on the `Project` cost-allocation tag. It scopes alerts to PortalsAI, but it only has history from tag activation, and anomaly detection needs about 10 days of it.
- **C.** Import the console monitor into the stack.

**Lean: A, then add B later.** A works from day one. A $20 floor catches anything the size of November's $86. Once the tags have a month of history, a tag monitor can be added. The console budget is deleted too, since `cost.yml`'s budget replaces it.

### Decision 3 — Tag values and coverage

- **Values.** `Project=portalai` everywhere. `Env=dev|prod` on the per-env stacks, and `Env=shared` on the four stacks both envs use (`dns-certs`, `dns-email`, `demo-toolpack`, `iam`). Splitting a shared cost between envs would be guesswork.
- **Coverage.** Every `aws cloudformation deploy` gets `--tags Project=portalai Env=<env>`. A parity test then fails any invocation without them, so a new deploy step can't silently drop the tags.
- **ECS.** The service gets `PropagateTags: SERVICE` and `EnableECSManagedTags: true`, so Fargate cost splits by env.
- **Secrets.** `portalops vars` tags what it creates, and a one-off backfill tags the existing 35 secrets.
- **RDS.** `CopyTagsToSnapshot: true` lets the pre-migration snapshots inherit the tags.
- **IAM.** `iam.yml` adds the tagging actions the infra roles lack (ElastiCache, RDS, CloudFront, SSM). An admin applies it before the first tagged deploy.

**Lean: as above.** `Env=shared` is honest about costs that can't be split, and the parity test stops tags drifting.

### Decision 4 — Which reductions to implement

Each option with its monthly saving, risk and dependency. The user picks which ones land in this PR.

| # | Option | $/mo saved | Risk | Dependencies |
|---|---|---|---|---|
| R1 | **Prod memory 8 → 4 GB** (2 tasks, CPU unchanged) | 20.50 | Low. Peak use is 180 MB; a whole-workbook import is the risk, so a large-file import is the gate | Deploy value plus a large-file import check on app-dev at 4 GB first. Doesn't need streaming parse, since dev already runs imports at 4 GB |
| R2 | **Dev memory 4 → 2 GB** | 5.13 | Medium. Dev becomes smaller than prod, so it stops proving prod-sized imports | None; the 2048 key exists |
| R3 | **Dev: tasks in public subnets, no NAT** | 28.80 | Low. Tasks get public IPs, but their security group admits only the ALB. RDS and Redis stay private. | `network.yml` makes the NAT conditional; `backend.yml` takes subnets and `AssignPublicIp` as parameters. The dev bastion moves to a public subnet with a public IP so SSM can reach it. One-off ECS tasks use the same settings |
| R4 | **Prod: R3 as well** | 25.20 | Low–medium. The same posture change on prod (2 task IPs + bastion IP replace the NAT and its EIP) | R3 proven on dev first |
| R5 | **NAT instance** (alternative to R3/R4) | ~29.70 per env | Medium. A single instance to patch and watch | AMI choice, auto-recovery |
| R6 | **VPC endpoints instead of NAT** | none | Rejected. Tasks need general internet egress, and four interface endpoints × 2 AZs cost $57.60, more than the NAT | — |
| R7 | **Prune pre-migration snapshots** (keep the last 5) | ~5.50 now, and stops the growth | Low. Rollback past 5 releases uses the automated 14-day backups | A prune step after the snapshot in `deploy-prod.yml`, and `rds:DeleteDBSnapshot` scoped to `portalai-prod-premigrate-*` |
| R8 | **Scheduled dev scale-down** (nights and weekends) | ~14 | Medium. E2E, `verify-login`, agent sessions and running jobs break off-hours, and a deploy can undo the schedule | EventBridge Scheduler, IAM, a deploy interaction |
| R9 | **Prod Redis 2 → 1 node** | 11.52 | Medium. Loses automatic failover for the job queue | Reverses a recorded decision and a parity rule |
| R10 | **Prod CPU 1 → 0.5 vCPU** | 23.30 | High. Peak is 53% of 1 vCPU, so it would saturate | — |
| R11 | **Secrets consolidation** | ~5–8 | Medium. Changes the `portalops vars` catalog and the backend.yml secret-coverage parity rule | Catalog and template change |
| R12 | **Public IPv4 reduction** | — | Not possible. Each ALB needs two AZs, and R3/R4 already account for the NAT EIPs | — |

**Lean: R1 + R3 + R7 now, and R4 after R3 has run on dev for a week. That's about $55/mo now and $80 with R4.** Each is low-risk, and none reverses a decision already recorded in a guard.

**Decided (2026-12-02): R1 and R7 only. R3 and R4 are dropped.** The posture review found that removing the NAT weakens security even though inbound stays ALB-only:
- tasks with public IPs leave a single security group as the only barrier;
- AWS best-practice checks would flag it (ECS.2 for public task IPs, EC2.9 for the bastion), and dev and prod share the account an audit would scan;
- the fixed egress IP goes, which enterprise customers allowlist for webhook toolpacks and REST connectors, and which egress filtering (the SaaS baseline's open allow-list item in `docs/DEPLOYMENT_SECURITY_REVIEW.md`) would need.

The network topology stays as it is, and the ticket now saves about $26/mo.

- **Rejected:** R6, R10 and R12.
- **Not worth it:** R8, R9 and R11 cost more in friction, availability or churn than they save.
- **R2** is the user's call. It trades $5 for dev no longer matching prod's import headroom.

## Tradeoff comparison

|  | Admin-applied `cost.yml` | Replace console alerting | Tags via a parity-guarded `--tags` | R1 + R3 + R7 (+R4) |
|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes |
| Needs admin action | Yes (stack + `iam.yml`) | Yes (delete console resources) | Yes (activate tags) | No |
| Changes a guard | No | No | Yes (new parity rule) | Yes (network params) |

## Recommendation

1. Add `infra/cloudformation/cost.yml`, applied once per account by an admin. It holds an SNS topic with a policy that lets `budgets.amazonaws.com` and `costalerts.amazonaws.com` publish, an email subscription whose address is a parameter, a monthly cost budget, and a SERVICE anomaly monitor with an `IMMEDIATE` subscription at impact ≥ $20 or ≥ 40%.
2. Before deploying it, delete the console budget "My Monthly Cost Budget", the "Default-Services-Monitor" anomaly monitor and its subscription.
3. Tag every `aws cloudformation deploy` with `--tags Project=portalai Env=<dev|prod|shared>`, and add a parity rule that fails any invocation without them.
4. Add the missing tagging actions to the infra roles in `iam.yml`, applied by an admin before the first tagged deploy.
5. Set `PropagateTags: SERVICE` and `EnableECSManagedTags: true` on the ECS service, and `CopyTagsToSnapshot: true` on the RDS instance.
6. Tag secrets at creation in `portalops vars`, and backfill the existing ones once.
7. Activate `Project` and `Env` as cost-allocation tags in Billing.
8. Implement R1 and R7. R3 and R4 are dropped to keep the private-subnet posture and the fixed egress IP (see Decision 4).
9. Record each implemented option's before/after estimate in this doc. Add a "Cost alerting" section to `docs/AWS_CLI_OPS.md` (where alerts go, how to change thresholds, how to read the env split), cross-linked from `docs/TIER_PRICING_MODEL.md`.

## Open questions

1. **Which address gets the alerts?** It's a deploy-time parameter, never in the repo. Lean: a shared ops mailbox rather than a person's inbox, so alerts survive a role change. **Open: chosen at deploy time.**
2. **Budget amount.** At the current $334 run rate, a $400 budget's 80% alert ($320) would fire late every month until the reductions land. Lean: deploy at $400. The reductions land in this PR, which takes the run rate to about $280. Once a full month confirms that, lower the budget to about 1.2 × the steady state ($340), so 80% fires only on drift. **Decided: $400 now, lowered once a post-reduction month confirms the run rate.**
3. **R4 in this PR or a follow-up?** Lean: this PR, as a separate commit deployed after a week of R3 on dev. That holds the PR open longer; if that matters more, file R4 as its own ticket. **Decided: neither. R3 and R4 are dropped on security grounds (see Decision 4).**
4. **R2: take the extra $5?** Lean: no. Dev is where a prod-sized import gets proven before release. **Decided: no.**
5. **Snapshot keep-count.** Lean: 5, which covers about a month of releases. Older rollbacks use point-in-time restore inside the 14-day window. **Decided: keep 5.**

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the snapshot prune runs after the new snapshot is `available`, deletes only `portalai-prod-premigrate-*`, and sorts by creation time, so a concurrent deploy can't delete the snapshot it just took. Tag propagation is idempotent.
- **Accuracy & auditability.** Lean: the AWS bill is the record of truth; this adds alerts and a split. Thresholds live in git (`cost.yml`), so a change is reviewable, which the console budget never was.
- **Failure modes.** Lean: an unconfirmed SNS subscription sends nothing, so confirming it and sending a test notification is an acceptance step. A failed tag on a deploy fails the deploy (fail closed), which is why the IAM change lands first. R3 removes the NAT as a single point of failure for dev egress.
- **Scale & unbounded growth.** Lean: snapshot pruning ends an unbounded growth (one snapshot per prod release, forever). Nothing else here grows with use.
- **Multi-tenancy.** N/A because these are account-level infra costs. Per-org usage is metered by the app's own cost gate (#169/#172), not by AWS tags.
- **Contract stability.** Lean: the `Env` tag and budget parameter let a future residency or staging env plug in with one value. Residency installs run in customers' accounts and are out of scope.
- **Data lifecycle.** Lean: the budget period is the calendar month, which is what AWS bills on. Snapshot retention follows the release cadence (last 5) rather than an arbitrary age.

## What this doesn't decide

- **Savings Plans or Reserved Instances.** About $110/mo of Fargate is too small to commit.
- **Streaming CSV/XLSX parse.** Only a cut below 4 GB would need it. R1 doesn't.
- **A cost surface in the app or in `portalops`.** The issue keeps config in CloudFormation only.
- **The non-PortalsAI resources** in the account (the `portfolio-*` and `btdev-*` stacks). Tags exclude them from the split, and they aren't touched.
- **Exact CloudFormation shapes** (subnet parameters, conditions, the IAM statements). Those belong in the spec.

## Next step

`/spec 1160` pins the contract:
- the `cost.yml` resources and parameters;
- the `--tags` parity rule;
- the `iam.yml` statements;
- the `network.yml` / `backend.yml` parameters for the R3 posture;
- the prune step.

`/plan 1160` then slices it. Likely order: IAM and tags first (admin-applied, then the tagged deploys), `cost.yml` with the console cleanup, R1 and R7, R3 on dev, the runbook section, and R4 last, after the week on dev.
