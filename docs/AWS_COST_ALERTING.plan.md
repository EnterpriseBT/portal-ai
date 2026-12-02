# AWS cost alerting and per-env cost visibility — Plan

**This plan implements the cost alerting stack, cost-allocation tags across every PortalsAI stack and secret, the IAM that tagging needs, and the R1 (prod memory) and R7 (snapshot pruning) reductions, TDD-sequenced. The network posture is unchanged and pinned by tests.**

Spec: `docs/AWS_COST_ALERTING.spec.md`. Discovery: `docs/AWS_COST_ALERTING.discovery.md`. Issue: #1160.

Five slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `chore/1160-aws-cost-alerting`**, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd packages/devops-cli && npm run test:unit
cd packages/cli-env && npm run test:unit
```

Each slice:
1. write failing tests;
2. make the smallest change that greens them;
3. focused run;
4. `npm run lint && npm run type-check` at the boundary;
5. next slice.

The templates and workflows aren't TypeScript, so their "type-check" is the parity tests parsing them. `deploy-parity.test.ts`'s `loadTemplate` / `loadIam` keep CloudFormation's unknown tags, and new tests reuse them.

**Operator steps sit between some slices.** Applying `iam-tagging.yml`, deleting the console alerting, deploying `cost.yml`, activating tags and backfilling secrets need an admin and can't run in CI. Each slice lists its operator step under **Then (operator)**. Nothing in a later slice's tests depends on those steps; only the dev verification dispatch does.

**Sequencing rationale**

1. **IAM tagging policies + snapshot-prune permission.** They go first because the first tagged deploy fails closed without them, and an admin must apply them before any dispatch.
2. **`--tags` on every deploy, task-tag propagation and the network-posture pins.** It needs slice 1 applied before the first tagged deploy, which is the `deploy-dev` that runs on merge. The pins land here so every later slice runs under them.
3. **`cost.yml`, the runbook section and the console cleanup.** Independent of the tags in code, but the runbook documents the whole admin sequence, so it follows slices 1–2.
4. **`cli-env` secret tagging.** A leaf change in a package of its own. It sits after the runbook, which already names the backfill.
5. **R1 + R7 in `deploy-prod.yml`.** Prod-only. It reaches prod only with the first release after merge, and touches the same workflow slice 2 tagged.

---

## Slice 1 — IAM: tagging policies and the snapshot-prune permission

Adds `portalai-deploy-{dev,prod}-tagging` and the `RdsPremigrateSnapshotPrune` statement. No workflow uses them yet.

**Files**

- New: `infra/cloudformation/iam-tagging.yml` (stack `portalai-iam-tagging`):
  - `DeployDevTaggingPolicy` and `DeployProdTaggingPolicy`, with the per-service statements from the spec, scoped to the env's ARNs, region-bounded, and with no `ec2:` actions;
  - `DeployProdSnapshotPrunePolicy` with `RdsPremigrateSnapshotPrune`.
  - Not `iam.yml`, which is 478 bytes under CloudFormation's 51,200-byte inline-template limit.
- Edit: `packages/devops-cli/src/__tests__/deploy-parity.test.ts` — a new `describe` over `loadIam()`.
- New: `release-notes/unreleased/1160-aws-cost-alerting.md` — `kind: none` (nothing changes for users).

**Steps**

1. **Tests (spec 19–23).** Write these first, then run; they fail.
   - Both tagging policies exist, each with `Roles` naming the matching `github-cicd-deploy-<env>`.
   - Each grants the ElastiCache, RDS and CloudFront tag actions.
   - No statement in either has a `*` action or any `ec2:` action.
   - `rds:DeleteDBSnapshot` appears in exactly one statement, `RdsPremigrateSnapshotPrune`, whose resource is `snapshot:portalai-prod-premigrate-*`.
   - Every `AWS::IAM::ManagedPolicy` document serializes under 6144 characters.
2. **Implement.** Add the two policies and the statement. Green.
3. Lint + type-check.

**Then (operator):** an admin applies `iam-tagging.yml` (`aws cloudformation deploy --stack-name portalai-iam-tagging --template-file infra/cloudformation/iam-tagging.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared`) and confirms the dev deploy role lists `portalai-deploy-dev-tagging` and the prod role `portalai-deploy-prod-tagging` and `portalai-deploy-prod-snapshot-prune`, beside their app and infra policies.

**Done when:** cases 19–23 pass, and the live roles carry the tagging policies.

**Risk:** the 6144-character limit. Case 23 catches it before apply. If a policy goes over, split it by service group, not by trimming scope.

---

## Slice 2 — Tags on every deploy, task-tag propagation and the network-posture pins

Every workflow deploy carries `Project` and `Env`. ECS tasks inherit them. Tests lock the private-subnet posture so a later cost change can't loosen it silently.

**Files**

- Edit:
  - `.github/workflows/deploy-dev.yml`, `.github/workflows/deploy-prod.yml`, `.github/workflows/deploy-static-site.yml` — `--tags Project=portalai Env=<value>` on every `aws cloudformation deploy`, per the spec's stack map, placed before the final flag with no comment lines inside the continued arguments;
  - `infra/cloudformation/backend.yml` — `PropagateTags: SERVICE` and `EnableECSManagedTags: true` on `ECSService`;
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`.

**Steps**

1. **Tests (spec 9–11, 15–18).** Run; they fail on the missing tags and the missing `PropagateTags`. The posture pins (16–18) pass already: they lock in today's state.
   - Every deploy chunk across the three workflows carries `--tags` with `Project=portalai`.
   - `Env` matches the stack-name map.
   - `deploy-prod.yml` has no `Env=dev` and no `Env=shared`.
   - The backend service keeps `AssignPublicIp: DISABLED` and the private-subnet exports, and sets `PropagateTags` / `EnableECSManagedTags`.
   - The ECS security group's only ingress source is the ALB security group.
   - The bastion is in a private subnet and its security group has no ingress.
   - `network.yml`'s NAT and private default route carry no `Condition`.
2. **Implement.** Add the flags and the two service properties. Green.
3. Lint + type-check. Re-run the existing "no comments inside continued arguments" and "stated sizing" rules, which must stay green.

**Then (operator):**
- **A branch can't deploy.** The dev deploy role trusts only runs from `main` (a branch dispatch, run 46777582800, was refused at sign-in before deploying anything), so slice 2 is verified in two steps.
- **Before merge (done 2026-12-02):** IAM's policy simulator, run against the deploy roles' live policies and the real resource ARNs. The dev role may tag every dev resource type the stacks hold. It's denied on prod's cache and database, on any snapshot delete, and on CloudFront tag keys other than `Project`/`Env`. The prod role may delete only `portalai-prod-premigrate-*` snapshots.
- **After merge:** the first `deploy-dev` on `main` is the real check. Watch it. An AccessDenied in a stack's events names an action CloudFormation calls beyond the simulated set, and that stack rolls back with the app untouched. Add the action to `iam-tagging.yml` scoped to dev, have the admin re-apply it, and re-run.
- Confirm afterwards that a dev resource of each type (ElastiCache group, RDS instance, CloudFront distribution, a running task) shows `Project` and `Env`.

**Done when:**
- cases 9–11 and 15–18 pass, and the policy simulation shows the actions allowed and the scoping held (before merge);
- the first `deploy-dev` on `main` is green, with E2E and `verify-login` green, and dev resources and tasks carry the tags (after merge).

**Risk:**
- **Gaps in the tagging permissions** surface only on the live dispatch. That's why it runs on dev before merge; prod sees the same actions with the prod ARNs, and slice 1's prod policy mirrors dev's.
- **The ECS service update.** Adding `PropagateTags` rolls the service once. Rolling it is normal and the circuit breaker covers it.

---

## Slice 3 — `cost.yml`, the runbook section and the console cleanup

The account-level alerting stack and the operator documentation for the whole one-time sequence.

**Files**

- New: `infra/cloudformation/cost.yml` — the parameters, the SNS topic, topic policy and email subscription, the budget, the anomaly monitor and the subscription, exactly as the spec pins them.
- New: `packages/devops-cli/src/__tests__/cost-stack.test.ts` — loads `cost.yml` with the same YAML handling as `loadTemplate`.
- Edit: `docs/AWS_CLI_OPS.md` — new "## Cost alerting and allocation" section: where alerts go, changing the address or thresholds, the six-step admin sequence, and reading the `Env` split.

**Steps**

1. **Tests (spec 1–8).** Run; they fail because the file doesn't exist.
   - `AlertEmail` has no default, and no `infra/` or `.github/` file contains an email address.
   - The budget's shape and default of 400.
   - Exactly three notifications (ACTUAL 80, ACTUAL 100, FORECASTED 100) to the topic.
   - Publish is granted only to the two service principals, each conditioned on `aws:SourceAccount`.
   - The topic has no KMS key.
   - The monitor is SERVICE.
   - The subscription is IMMEDIATE, with an absolute-impact threshold (`AnomalyImpactUsd`, $20).
   - `DependsOn` the topic policy from the budget and the subscription.
2. **Implement** `cost.yml`. Green.
3. **Write the runbook section.** Run `npm run lint:doc-pointers` if any source comment cites it.
4. Lint + type-check.

**Then (operator), in the runbook's order:**
1. delete the console budget, anomaly subscription and monitor;
2. deploy `cost.yml` with the alert address;
3. confirm the subscription from the email;
4. `aws sns publish` a test message and see it arrive;
5. activate the `Project` and `Env` cost-allocation tags. They appear about 24h after the first tagged deploy uses them, so this step runs after merge; if they aren't listed yet, do it the next day.

**Done when:**
- cases 1–8 pass;
- `aws budgets describe-budgets` lists only `portalai-monthly`, and `aws ce get-anomaly-monitors` only `portalai-services`;
- the test email arrived;
- both tag keys are `Active`.

**Risk:**
- **No alerts between deleting the console resources and the new stack being confirmed.** That's minutes, and November proved the old ones weren't alerting anyway.
- **Email never confirmed.** An unconfirmed subscription sends nothing, which is why confirming it is part of "done".

---

## Slice 4 — `cli-env`: tag secrets at creation

New secrets from `portalops vars` carry `Project` and `Env`. The existing ones are backfilled once, by the runbook step from slice 3.

**Files**

- Edit:
  - `packages/cli-env/src/aws.ts` — `costEnvTag(def)` and `Tags` on `putSecret`'s `CreateSecretCommand`;
  - `packages/cli-env/src/__tests__/aws.test.ts` — extend the `putSecret (#192)` block.

**Steps**

1. **Tests (spec 24–27).** Run; they fail.
   - The create path sends `Project=portalai` and `Env=dev` for app-dev, and `Env=prod` for prod.
   - The update path sends no `Tags`.
   - `costEnvTag` maps `production` → `prod` and `staging` → `dev`.
2. **Implement.** Green.
3. Lint + type-check. `packages/devops-cli` consumes `cli-env`, so run its `npm run test:unit` too; nothing there should change.

**Then (operator):** run the runbook's secret-tag backfill (`aws secretsmanager tag-resource` over `portalai/dev/*` and `portalai/prod/*`), and check one secret per env with `describe-secret`.

**Done when:** cases 24–27 pass, both packages' suites are green, and every `portalai/*` secret carries `Project` and `Env`.

**Risk:** none beyond the operator role's existing `secretsmanager:TagResource`. Tags don't affect the RDS-managed secrets' `aws:rds:*` tags, which `iam.yml` reads.

---

## Slice 5 — R1 and R7 in `deploy-prod.yml`

Prod task memory drops to 4 GB. Pre-migration snapshots are tagged at creation and pruned to the newest 5.

**Files**

- Edit:
  - `.github/workflows/deploy-prod.yml`:
    - `Memory=4096` on both backend deploys (`Cpu=1024` unchanged);
    - `--tags Key=Project,Value=portalai Key=Env,Value=prod` on `create-db-snapshot`;
    - a new `Prune old pre-migration snapshots` step right after it, with `continue-on-error: true` and a `::warning::` on failure;
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`;
  - `docs/TIER_PRICING_MODEL.md` — §2's prod fixed-cost table updated for 4 GB tasks and pruned snapshots, plus a link to the runbook section.

**Steps**

1. **Tests (spec 12–14).** Run; they fail.
   - Every prod backend deploy passes `Memory=4096` with `Cpu=1024`.
   - The snapshot step tags `Env,Value=prod`.
   - The prune step comes after it, filters on the `portalai-prod-premigrate-` prefix and `available` status, keeps 5 and is `continue-on-error: true`.
2. **Implement.** Green. The existing prod invariants (retention ≥ 14, deletion protection, replicated Redis, `Environment=prod` on every chunk) must stay green.
3. **Update the pricing table.** Lint + type-check.

**Then (operator), after merge:**
- **First prod release:** confirm the service runs at 4096, and that the prune left ≤ 5 `portalai-prod-premigrate-*` snapshots, all newer than the ones it deleted. Then import the largest supported file in the prod QA org and run `verify-login`.
- **After a full month:** record R1 and R7's before/after $/mo from Cost Explorer in the discovery doc.

**Done when:**
- cases 12–14 pass and all prod invariants hold;
- after the first release, prod runs at 4 GB, a large import succeeds, and ≤ 5 pre-migration snapshots remain.

**Risk:**
- **R1 out-of-memory on a large import.** Rollback: `Memory=8192`, then the next release.
- **The prune's first run** deletes 17 old snapshots in one go. Review the step's log on that release.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | IAM tagging policies, snapshot-prune permission, release note | 19–23 green; admin applies `iam-tagging.yml` |
| 2 | `--tags` everywhere, task-tag propagation, network-posture pins | 9–11, 15–18 green; policy simulation clean; first `deploy-dev` after merge green with resources tagged |
| 3 | `cost.yml`, the runbook section | 1–8 green; console alerting gone, test email received, tags active |
| 4 | `cli-env` secret tags | 24–27 green; secrets backfilled |
| 5 | Prod 4 GB, snapshot tags and prune, pricing table | 12–14 green; first prod release verified |

27 cases in total, matching the spec.

## Cross-slice notes

- **Admin-only steps need explicit go-ahead.** Applying `iam-tagging.yml`, deleting the console alerting, deploying `cost.yml`, activating tags and backfilling secrets are account changes. The agent's Admin credentials can run them, but each runs only when the user says to. The email address is typed at deploy time and never written to a file.
- **The dev deploy role trusts only runs from `main`.** So no slice can be proven by a real deploy before merge. Pre-merge evidence is the policy simulation; the real check is the first `deploy-dev` after merge, which should be watched.
- **Doc sync, all in this PR:**
  - `docs/AWS_CLI_OPS.md` (slice 3) and `docs/TIER_PRICING_MODEL.md` (slice 5);
  - `README.md`'s infra table still says "VPC, subnets, NAT gateway" for the network stack, which stays true;
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` needs no change, since egress, subprocessors and residency are unchanged;
  - nothing user-facing changes, hence the `kind: none` release note.
- **The month-later figures** for the acceptance criterion's before/after can't be captured before merge. Record the spec's estimates in the PR, and add the measured values to the discovery doc in a follow-up commit or note on the issue.
- **Required checks.** Only workflow YAML, templates, `cli-env` and docs change. `Static Checks`, `Unit Tests` (which run both packages' suites) and `Integration Tests` gate the PR as usual; none of the API's code changes, so integration should pass unchanged.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch with slice 1, tests first, one commit per slice.
