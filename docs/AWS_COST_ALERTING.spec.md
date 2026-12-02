# AWS cost alerting and per-env cost visibility — Spec

This spec pins the contract for [#1160](https://github.com/EnterpriseBT/portal-ai/issues/1160):
- an account-level cost alerting stack;
- cost-allocation tags on every PortalsAI stack and secret;
- the IAM that tagging needs;
- the two chosen reductions (R1, R7).

The design and the measurements behind it are in [`AWS_COST_ALERTING.discovery.md`](AWS_COST_ALERTING.discovery.md).

**Security and data residency stay as they are.**
- The network layout doesn't change: API tasks, the bastion, the database and Redis all stay in private subnets, behind one NAT gateway per environment that gives each a fixed egress IP.
- Nothing moves out of us-east-1.
- No customer data reaches the new billing services.
- The alert emails carry cost figures only.

## Key decisions (flag for review)

1. **Alerting is a separate stack applied by an admin.** `infra/cloudformation/cost.yml` is deployed once per account by an admin, the way `portalai-iam` is. No workflow deploys it, the deploy roles gain no `budgets`, `ce` or `sns` actions, and the alert address is a deploy-time parameter that is never committed.
2. **The console alerting is deleted first.** That means the budget "My Monthly Cost Budget", the anomaly monitor "Default-Services-Monitor" and its subscription. AWS allows one SERVICE-dimension monitor per account, so `cost.yml`'s monitor can't coexist with the console one.
3. **Budget (confirmed).** $400/month; email at 80% and 100% of actual spend and at 100% of forecast. Lower it to ≈1.2 × the steady state once a full month after the reductions confirms the run rate.
4. **Anomaly alert.** Fires on total impact **≥ $20** (absolute only), delivered `IMMEDIATE` through SNS. Changed in code review from "≥ $20 or ≥ 40%": the percentage branch emailed on cents-sized changes to cheap services, and a noisy channel gets ignored. November's $86 spike still alerts.
5. **Tags.**
   - Every stack gets `Project=portalai` and `Env=dev|prod|shared`.
   - `shared` covers `portalai-dev-dns-certs`, `portalai-dns-email`, `portalai-demo-toolpack`, `portalai-iam` and `portalai-cost`.
   - A parity rule fails any `aws cloudformation deploy` without the tags, because a deploy without `--tags` can drop them.
6. **Tagging permissions live in a new policy per env, scoped to that env's resources.**
   - `portalai-deploy-{dev,prod}-tagging` holds the tag, untag and read actions the deploy roles lack. The existing app and infra policies are near the 6144-character managed-policy limit, so a third policy keeps them under it.
   - Tags already gate access: the operators' SSM sessions are conditioned on `aws:ResourceTag/Name` (`iam.yml:191, 297`). So the new policy grants no EC2 actions and never touches the `Name` key.
   - They live in a companion stack, `infra/cloudformation/iam-tagging.yml` (`portalai-iam-tagging`), not in `iam.yml`: `iam.yml` is 50,722 bytes, 478 under CloudFormation's 51,200-byte inline-template limit. A test now fails any template over that limit.
   - An admin applies `iam-tagging.yml` before the first tagged deploy.
7. **Reductions (confirmed): R1 and R7.**
   - **R3 and R4 (removing the NAT) are dropped (2026-12-02).** API tasks would move to public subnets. That removes defense in depth (one security-group mistake would expose a task), raises AWS best-practice findings (ECS.2, EC2.9) in the account an audit would scan, and gives up the single fixed egress IP that enterprise customers allowlist and that future egress filtering needs.
   - **R2 is not taken.** Dev stays at 4 GB, so it still proves prod-sized imports.
8. **Snapshot pruning (confirmed).** Keep the newest **5** `portalai-prod-premigrate-*` snapshots. The prune never blocks a deploy (`continue-on-error`, with a warning). The 14-day automated backups and deletion protection are untouched, so the public "Backups" claim (`apps/site/src/lib/security-controls.ts`) stays true.
9. **Snapshots get tags at creation.** The pre-migration snapshot is tagged by `create-db-snapshot --tags`, not by setting `CopyTagsToSnapshot` on the instance. That setting would need `rds:ModifyDBInstance` on the deploy role. `rds:AddTagsToResource` is already granted (`iam.yml:875-882`).

## Scope

### In scope

- `cost.yml` and its runbook.
- Removing the console budget and anomaly monitor.
- `--tags` on every workflow deploy, plus the parity rule.
- `iam-tagging.yml` (new): the tagging policies and the snapshot-prune permission.
- ECS task-tag propagation.
- `portalops vars` tagging secrets at creation, plus a one-off backfill.
- Activating the `Project` and `Env` cost-allocation tags.
- The reductions:
  - **R1:** prod Fargate memory 8 → 4 GB;
  - **R7:** pruning the pre-migration snapshots.

### Out of scope

- **Any network topology change.** No NAT removal (R3/R4 dropped), no NAT instance, no VPC endpoints, no public subnets for tasks or the bastion.
- **The open egress allow-list item** in `docs/DEPLOYMENT_SECURITY_REVIEW.md`'s SaaS baseline. It's worth its own ticket on the SOC 2 path, and keeping the NAT keeps it possible.
- The other rejected or deferred options in the discovery doc (R2, R5, R6, R8–R12).
- Savings Plans.
- Streaming parse.
- Residency installs.
- A cost surface in the app or in `portalops`.
- Non-PortalsAI stacks (`portfolio-*`, `btdev-*`): left untagged and untouched.

## Surface

### `infra/cloudformation/cost.yml` (new) — stack `portalai-cost`

**Parameters**

| Name | Type | Default | Constraint |
|---|---|---|---|
| `AlertEmail` | String | none (required) | `AllowedPattern: ^[^@\s]+@[^@\s]+\.[^@\s]+$` |
| `MonthlyBudgetUsd` | Number | `400` | `MinValue: 1` |
| `AnomalyImpactUsd` | Number | `20` | `MinValue: 1` |

**Resources**

- **`CostAlertsTopic`** (`AWS::SNS::Topic`), named `portalai-cost-alerts`. It has no KMS key, because Budgets and Cost Anomaly Detection can't publish to a topic encrypted with an AWS-managed key. It carries cost figures only, no customer data.
- **`CostAlertsTopicPolicy`** (`AWS::SNS::TopicPolicy`). It allows `sns:Publish` to two service principals, `budgets.amazonaws.com` and `costalerts.amazonaws.com`, each with `Condition: StringEquals aws:SourceAccount: !Ref AWS::AccountId`. No other principal may publish.
- **`CostAlertsEmail`** (`AWS::SNS::Subscription`), protocol `email`, endpoint `!Ref AlertEmail`.
- **`MonthlyBudget`** (`AWS::Budgets::Budget`):
  - `BudgetName: portalai-monthly`, `BudgetType: COST`, `TimeUnit: MONTHLY`, `BudgetLimit: {Amount: !Ref MonthlyBudgetUsd, Unit: USD}`, no cost filters (account-wide);
  - `NotificationsWithSubscribers`, each with `ComparisonOperator: GREATER_THAN`, `ThresholdType: PERCENTAGE` and the SNS topic as subscriber: `ACTUAL` 80, `ACTUAL` 100, `FORECASTED` 100;
  - `DependsOn: CostAlertsTopicPolicy`.
- **`ServiceAnomalyMonitor`** (`AWS::CE::AnomalyMonitor`): `MonitorName: portalai-services`, `MonitorType: DIMENSIONAL`, `MonitorDimension: SERVICE`.
- **`AnomalyAlerts`** (`AWS::CE::AnomalySubscription`):
  - `SubscriptionName: portalai-anomalies`, `Frequency: IMMEDIATE`, `MonitorArnList: [!Ref ServiceAnomalyMonitor]`, `Subscribers: [{Type: SNS, Address: !Ref CostAlertsTopic}]`, `DependsOn: CostAlertsTopicPolicy`;
  - `ThresholdExpression` is a `!Sub` JSON string with one `Dimensions` rule: `ANOMALY_TOTAL_IMPACT_ABSOLUTE` ≥ `${AnomalyImpactUsd}`, `MatchOptions: [GREATER_THAN_OR_EQUAL]`.

**Outputs:** `CostAlertsTopicArn`.

**Deployed by an admin:**

```
aws cloudformation deploy --stack-name portalai-cost \
  --template-file infra/cloudformation/cost.yml \
  --parameter-overrides AlertEmail=<address> \
  --tags Project=portalai Env=shared --no-fail-on-empty-changeset
```

Later updates omit `AlertEmail` to keep the stored value.

### Tags on every workflow deploy

- **The flag.** Every `aws cloudformation deploy` in `deploy-dev.yml`, `deploy-prod.yml` and `deploy-static-site.yml` carries `--tags Project=portalai Env=<value>`.
- **Placement.** It goes after `--parameter-overrides …` and before the final flag, with no comment lines inside the continued arguments (existing rule, `deploy-parity.test.ts:1172-1218`).
- **Values.**

  | Stack | `Env` |
  |---|---|
  | `portalai-dev-*`, except `portalai-dev-dns-certs` | `dev` |
  | `portalai-prod-*` | `prod` |
  | `portalai-dev-dns-certs`, `portalai-dns-email`, `portalai-demo-toolpack` | `shared` |
  | `deploy-static-site.yml` | `${{ inputs.environment }}`, whose values are `dev` / `prod` |

### `infra/cloudformation/iam-tagging.yml` (new) — stack `portalai-iam-tagging`

Account-global and applied by an admin, like `portalai-iam`. It is a separate template because `iam.yml` sits at the inline-template size limit.

- **New `DeployDevTaggingPolicy` and and `DeployProdTaggingPolicy`** (`AWS::IAM::ManagedPolicy`):
  - named `portalai-deploy-dev-tagging` / `portalai-deploy-prod-tagging`, `Roles: [github-cicd-deploy-dev]` / `[github-cicd-deploy-prod]`;
  - region-bounded with `aws:RequestedRegion: us-east-1`, except CloudFront and IAM, which are global;
  - one statement per service, scoped to the env's ARN patterns already used in the infra policies where the service allows it.
  - **No EC2 actions.** The infra policy's existing `ec2:*` already covers EC2 tagging, and the new policy must not widen anything around the `Name` tag that SSM access depends on.

  | Service | Actions |
  |---|---|
  | ElastiCache | `elasticache:AddTagsToResource`, `RemoveTagsFromResource`, `ListTagsForResource`, `DescribeReplicationGroups`, `DescribeCacheClusters`, `DescribeCacheSubnetGroups` |
  | RDS | `rds:AddTagsToResource`, `RemoveTagsFromResource`, `ListTagsForResource`, `DescribeDBInstances`, `DescribeDBSubnetGroups` |
  | CloudFront | `cloudfront:TagResource`, `UntagResource`, `ListTagsForResource`, `GetDistribution`, `GetDistributionConfig` |
  | Lambda | `lambda:TagResource`, `UntagResource`, `ListTags` (dev only; `portalai-*` functions) |
  | ECR | `ecr:TagResource`, `UntagResource`, `ListTagsForResource` |
  | Logs | `logs:TagResource`, `UntagResource`, `ListTagsForResource`, `TagLogGroup`, `UntagLogGroup` |
  | KMS | `kms:TagResource`, `UntagResource`, `ListResourceTags` |
  | ACM | `acm:AddTagsToCertificate`, `RemoveTagsFromCertificate`, `ListTagsForCertificate` (dev only; it owns the cert) |
  | IAM | `iam:TagRole`, `UntagRole`, `TagPolicy`, `UntagPolicy`, `TagInstanceProfile`, `UntagInstanceProfile`, on `role/portalai-*`, `policy/portalai-*`, `instance-profile/portalai-*` |
  | ECS | `ecs:UntagResource`, `ListTagsForResource` on the env's cluster, service and task-definition ARNs (`TagResource` is already granted) |
  | ELB | `elasticloadbalancing:AddTags`, `RemoveTags` (`DescribeTags` is covered by the existing `Describe*`) |

  - **Gaps:** if the first tagged dev deploy hits AccessDenied for an action not listed here, add it to this policy, scoped the same way. IAM's policy simulator covers the predicted actions before merge; the first `deploy-dev` after merge is where an unpredicted one surfaces.
- **New `DeployProdSnapshotPrunePolicy`** (`portalai-deploy-prod-snapshot-prune`, `Roles: [github-cicd-deploy-prod]`), one statement `RdsPremigrateSnapshotPrune`: `rds:DeleteDBSnapshot` on `arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:snapshot:portalai-prod-premigrate-*`. Deletion is limited to that prefix; automated backups and the instance are out of reach.

### `infra/cloudformation/backend.yml`

- **`ECSService`** adds `PropagateTags: SERVICE` and `EnableECSManagedTags: true`, so each task carries its stack's `Project` and `Env` and Fargate cost splits by env.
- Network configuration doesn't change: private subnets, `AssignPublicIp: DISABLED`.

### `deploy-prod.yml`

- **R1:** the backend deploys pass `Memory=4096` (`Cpu=1024` unchanged).
- **R7:**
  - The `Snapshot the database before migrating` step adds `--tags Key=Project,Value=portalai Key=Env,Value=prod` to `create-db-snapshot`.
  - A new step, `Prune old pre-migration snapshots`, runs right after it with `continue-on-error: true`. It lists manual snapshots of `portalai-prod` whose id starts with `portalai-prod-premigrate-` and whose status is `available`, sorts them by `SnapshotCreateTime`, and deletes all but the newest 5. On failure it prints `::warning::`.

### `packages/cli-env/src/aws.ts`

- **`putSecret(def, name, value)` keeps its signature.** On the create path it sends `CreateSecretCommand({ Name, SecretString, Tags: [{Key: "Project", Value: "portalai"}, {Key: "Env", Value: costEnvTag(def)}] })`. The update path (`PutSecretValue`) doesn't change; existing secrets are backfilled once (see the runbook).
- **New `costEnvTag(def: EnvironmentDefinition): "dev" | "prod"`** maps `kind: "production"` → `prod` and everything else → `dev`. A local env has no AWS config and never reaches it.
- **Permissions:** the operator write roles already allow `secretsmanager:TagResource` (`iam.yml:338-346`). The RDS-managed secrets' `aws:rds:*` tags, which `iam.yml:177, 288` read, are owned by AWS and untouched.

### Runbook: `docs/AWS_CLI_OPS.md` → new "## Cost alerting and allocation"

- **Where alerts go:** the `portalai-cost-alerts` topic and its email subscription. How to change the address: redeploy with `AlertEmail=`, then confirm the new subscription.
- **Changing thresholds:** redeploy with `MonthlyBudgetUsd=` / `AnomalyImpactUsd=`.
- **The one-time admin sequence, in order:**
  1. apply `iam-tagging.yml` as `portalai-iam-tagging`;
  2. delete the console budget, anomaly subscription and monitor;
  3. deploy `cost.yml`, then confirm the email subscription and `aws sns publish` a test message;
  4. activate the cost-allocation tags with `aws ce update-cost-allocation-tags-status` for `Project` and `Env` (keys appear about 24h after first use);
  5. backfill the secrets' tags with `aws secretsmanager tag-resource` over `portalai/dev/*` and `portalai/prod/*`;
  6. tag `portalai-iam` by re-applying it with `--tags`.
- **Reading the split:** Cost Explorer grouped by tag `Env`, monthly. Untagged spend is history before activation or non-PortalsAI resources.
- **Cross-links:** `docs/TIER_PRICING_MODEL.md` §2 links to this section, and the prod fixed-cost table there is updated for R1 and R7.

## Migration

None. No database schema change.

## Seed

None.

## TDD test plan

Run per package with `npm run test:unit` (never raw jest). All template and workflow tests parse the real files.

### `packages/devops-cli/src/__tests__/cost-stack.test.ts` (new)

1. `AlertEmail` has no `Default`, and no template or workflow under `infra/` or `.github/` contains an email address.
2. The budget is `COST` / `MONTHLY` with `BudgetLimit.Amount` = `!Ref MonthlyBudgetUsd`, defaulting to 400.
3. Its notifications are exactly ACTUAL 80, ACTUAL 100 and FORECASTED 100, as PERCENTAGE and GREATER_THAN, each with an SNS subscriber on the topic.
4. The topic policy grants `sns:Publish` only to `budgets.amazonaws.com` and `costalerts.amazonaws.com`, each conditioned on `aws:SourceAccount`.
5. The topic has no `KmsMasterKeyId`.
6. The anomaly monitor is `DIMENSIONAL` / `SERVICE`.
7. The subscription is `IMMEDIATE`, its SNS subscriber is the topic, and its threshold JSON is a single absolute-impact rule on `AnomalyImpactUsd` (no percentage parameter).
8. The budget and the subscription both `DependsOn` the topic policy.

### `packages/devops-cli/src/__tests__/deploy-parity.test.ts` (extend)

9. Every `aws cloudformation deploy` chunk in `deploy-dev.yml`, `deploy-prod.yml` and `deploy-static-site.yml` carries `--tags` with `Project=portalai`.
10. `Env` matches the stack-name map above (for `deploy-static-site.yml`, `Env=${{ inputs.environment }}`).
11. `deploy-prod.yml` has no `Env=dev` and no `Env=shared`.
12. `deploy-prod.yml`'s backend deploys pass `Memory=4096` with `Cpu=1024`. The existing "stated sizing" rule still holds.
13. The snapshot step tags the snapshot with `Env,Value=prod`.
14. The prune step comes after it, filters on the `portalai-prod-premigrate-` prefix and `available` status, keeps 5 (`[:-5]` or an equivalent literal), and is `continue-on-error: true`.

### The network posture is pinned (same file, a new `describe`)

These lock in the dropped R3/R4 so a later cost change can't loosen the posture silently.

15. `backend.yml`'s service keeps `AssignPublicIp: DISABLED` and the private-subnet exports, and sets `PropagateTags: SERVICE` and `EnableECSManagedTags: true`.
16. The ECS security group's only ingress source is the ALB security group.
17. `bastion.yml` places the instance in a private subnet, and its security group has no `SecurityGroupIngress`.
18. `network.yml` declares an unconditional NAT gateway and a private default route through it.

### `iam-tagging.yml` (same file; `loadIam()` takes the template name)

19. Both tagging policies exist and are attached to the matching deploy role.
20. Each includes the ElastiCache, RDS and CloudFront tag actions.
21. Neither grants `*` actions or any `ec2:` action.
22. Across `iam.yml` and `iam-tagging.yml`, `rds:DeleteDBSnapshot` appears only in `RdsPremigrateSnapshotPrune`, attached to the prod deploy role and scoped to `snapshot:portalai-prod-premigrate-*`.
23. Every managed policy's JSON in both templates stays under 6144 characters, and every template under `infra/cloudformation/` stays at or under 51,200 bytes.

CloudFront tagging also carries a tag-key condition (only `Project` and `Env`), asserted alongside case 21, because distribution ids can't be scoped by name.

### `packages/cli-env/src/__tests__/aws.test.ts` (extend `putSecret`)

24. The create path sends `Tags` `Project=portalai` and `Env=dev` for app-dev.
25. It sends `Env=prod` for prod.
26. The update path sends no `Tags` and no `TagResource`.
27. `costEnvTag` maps `production` → `prod` and `staging` → `dev`.

**Totals ≈ 27 cases** across two packages: `npm run test:unit` in `packages/devops-cli` and in `packages/cli-env`. No migration or seed test.

## Acceptance criteria

- [ ] Cost Explorer can group the current month by `Env`, and `dev`, `prod` and `shared` each show spend. History before tag activation stays untagged.
- [ ] Fargate cost appears under the right `Env` (tasks carry propagated tags).
- [ ] The alert subscription is confirmed, and a test `sns publish` arrives by email.
- [ ] `cost.yml`'s budget is the only budget in the account, and its monitor the only anomaly monitor. The console ones are gone.
- [ ] The network posture is unchanged in both envs: API tasks and the bastion are in private subnets with no public IP, and each env still has its NAT gateway.
- [ ] Prod runs at `Memory=4096`, an import of the largest supported file succeeds in the prod QA org, and `verify-login` is green.
- [ ] Prod keeps at most 5 `portalai-prod-premigrate-*` snapshots after a release, and each new one carries `Project` and `Env` tags.
- [ ] The discovery doc records before/after $/mo for R1 and R7 from the next full month's Cost Explorer.

## Risks & rollback

- **A tagged deploy fails on a missing tag permission.** It fails closed: the stack rolls back and the app is untouched.
  - Detection: the CloudFormation event names the action.
  - Fix: add it to the env's tagging policy, scoped to that env, and re-apply `iam-tagging.yml`. The first `deploy-dev` after merge surfaces this before any prod release.
- **Tag permissions used for access.** Tags already gate SSM sessions (`aws:ResourceTag/Name`). The new policies grant no EC2 actions (test 21), and nothing in this ticket writes a `Name` tag, so who can open a bastion session doesn't change.
- **R1 OOM on a large import.**
  - Detection: exit code 137 in the task's `stoppedReason` and a failed import job.
  - Rollback: `Memory=8192` in `deploy-prod.yml`, then the next release. Dev has run imports at 4 GB since #424, which bounds the risk.
- **A slow, relative drift below $20 per anomaly isn't flagged by the anomaly alert.** The budget's 80%/100% and forecast alerts cover accumulated drift; lower `AnomalyImpactUsd` with a stack update if smaller jumps matter.
- **Prune deletes the wrong snapshot.** The deploy role can delete only `portalai-prod-premigrate-*` (test 22), and the prune keeps the newest 5 after the new one is `available`. Automated backups (14 days) and deletion protection are untouched. A compromised CI could delete pre-migration snapshots, but never the automated backups or the instance.
- **Unconfirmed subscription.** Nothing is sent until it's confirmed, which is why confirming it and a test publish are acceptance criteria.

## Files touched

- **New:** `infra/cloudformation/cost.yml`, `infra/cloudformation/iam-tagging.yml`, `packages/devops-cli/src/__tests__/cost-stack.test.ts`.
- **Edit:**
  - `infra/cloudformation/backend.yml` (tag propagation only);
  - `.github/workflows/deploy-dev.yml`, `deploy-prod.yml`, `deploy-static-site.yml`;
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`;
  - `packages/cli-env/src/aws.ts`, `packages/cli-env/src/__tests__/aws.test.ts`;
  - `docs/AWS_CLI_OPS.md`, `docs/TIER_PRICING_MODEL.md`, `docs/AWS_COST_ALERTING.discovery.md` (decisions and before/after figures).
- **Release note:** `release-notes/unreleased/1160-aws-cost-alerting.md` with `kind: none`. Nothing changes for users.

## Next step

`/plan 1160` sequences this into roughly five commit slices on this branch:
1. the IAM tagging policies, with the admin apply;
2. `--tags`, task-tag propagation and the parity and network-posture rules;
3. `cost.yml`, the runbook and the console cleanup;
4. `cli-env` secret tagging;
5. R1 and R7 in `deploy-prod.yml`.

Dev is verified by dispatching `deploy-dev` from the branch. The prod effects land on the first release after merge.
