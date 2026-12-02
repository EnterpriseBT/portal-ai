# aws-cost-alerting — Smoke Suite

Smoke test for [#1160](https://github.com/EnterpriseBT/portal-ai/issues/1160): AWS cost alerting, cost-allocation tags on every PortalsAI stack, ECS task and secret, and two prod cost cuts (4 GB tasks, pre-migration snapshots pruned to 5). **Branch under test:** `chore/1160-aws-cost-alerting` (PR [#1166](https://github.com/EnterpriseBT/portal-ai/pull/1166)).

**This change has no UI.** Every step is an AWS or CI check. They are tagged:
- **`— backend`:** an AWS CLI read anyone with operator read access can run;
- **`— manual`:** needs a human: an inbox, a judgment call, or a prod QA import.

`/smoke-walk` has nothing to drive in a browser here.

**When each section runs:**
- **§1** before merge. Its items were done on 2026-12-02; re-run the commands to confirm them yourself.
- **§2–§4** after merge.
- **§5** after the first prod release.
- **§6** once a full month has passed.

The PR can merge once §1 is confirmed and CI is green. §2 then runs on the first `deploy-dev`. The later sections are post-merge acceptance, tracked on #1160.

Filing bugs: use the template at the bottom.

---

## Preflight

### Environment

- [ ] AWS CLI signed in to the account with read access (`aws sts get-caller-identity`), region `us-east-1`. Steps that change something say so and need the `Admin` identity (MFA). — backend
- [ ] No `npm install`, build or migration: nothing in this PR runs in the app.

### Fixtures

- [ ] `export AWS_PAGER="" ACCT=$(aws sts get-caller-identity --query Account --output text)` — backend
- [ ] `export TOPIC=$(aws cloudformation describe-stacks --stack-name portalai-cost --query "Stacks[0].Outputs[?OutputKey=='CostAlertsTopicArn'].OutputValue" --output text)` — backend

### Reset between runs

- [ ] No reset needed: every step reads, except the test publish in §1.3 (a harmless email).

---

## §1 — Before merge: permissions, alerting, secrets (plan slices 1, 3, 4)

### 1.1 Tagging permissions are live and scoped

- [ ] `aws cloudformation describe-stacks --stack-name portalai-iam-tagging --query 'Stacks[0].[StackStatus,Tags]'` → `UPDATE_COMPLETE` or `CREATE_COMPLETE`, tagged `Project=portalai` and `Env=shared`. — backend
- [ ] `aws iam list-attached-role-policies --role-name github-cicd-deploy-dev --query 'AttachedPolicies[].PolicyName'` lists `portalai-deploy-dev-tagging`. — backend
- [ ] For `github-cicd-deploy-prod`, the same call lists `portalai-deploy-prod-tagging` and `portalai-deploy-prod-snapshot-prune`. — backend
- [ ] **Allowed.** `aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::$ACCT:role/github-cicd-deploy-dev --action-names elasticache:AddTagsToResource --resource-arns arn:aws:elasticache:us-east-1:$ACCT:replicationgroup:portalai-dev-tls --query 'EvaluationResults[0].EvalDecision'` → `"allowed"`. — backend
- [ ] **Scoped.** The same call against `replicationgroup:portalai-prod-tls` → `"implicitDeny"`: the dev role can't tag prod. — backend
- [ ] **Delete limited to pre-migration snapshots.** Simulating `rds:DeleteDBSnapshot` for `github-cicd-deploy-prod`:
  - `snapshot:portalai-prod-premigrate-x` → `"allowed"`;
  - `snapshot:rds:portalai-prod-2026-12-01` → `"implicitDeny"`. — backend

### 1.2 The network posture is unchanged (NAT removal was dropped)

- [ ] `aws ecs describe-services --cluster portalai-prod --services portalai-api-prod --query 'services[0].networkConfiguration.awsvpcConfiguration.assignPublicIp'` → `"DISABLED"`, and the same for `portalai-dev` / `portalai-api-dev`. — backend
- [ ] `aws ec2 describe-nat-gateways --filter Name=state,Values=available --query 'NatGateways[].Tags[?Key==\`Name\`].Value[]'` → `portalai-dev-nat` and `portalai-prod-nat`. — backend
- [ ] `aws ec2 describe-instances --filters "Name=tag:Name,Values=portalai-*-bastion" --query 'Reservations[].Instances[].[Tags[?Key==\`Name\`]|[0].Value,PublicIpAddress]'` → both bastions with `None` for the public IP. — backend

### 1.3 Cost alerting replaces the console alerting

- [ ] `aws budgets describe-budgets --account-id $ACCT --query 'Budgets[].[BudgetName,BudgetLimit.Amount]'` → exactly `portalai-monthly`, `400.0`. — backend
- [ ] `aws ce get-anomaly-monitors --query 'AnomalyMonitors[].MonitorName'` → exactly `portalai-services`. — backend
- [ ] `aws ce get-anomaly-subscriptions --query 'AnomalySubscriptions[].[SubscriptionName,Frequency,ThresholdExpression]'` → `portalai-anomalies`, `IMMEDIATE`, and a single `ANOMALY_TOTAL_IMPACT_ABSOLUTE` ≥ `20` rule. — backend
- [ ] `aws sns list-subscriptions-by-topic --topic-arn $TOPIC --query 'Subscriptions[].[Protocol,SubscriptionArn]'` → one `email` subscription whose ARN is a real ARN, not `PendingConfirmation`. — backend
- [ ] `aws sns publish --topic-arn $TOPIC --subject "Portals AI cost alerts: smoke" --message "Smoke test for #1160."`, and the email arrives at the alert mailbox within a few minutes. — manual

### 1.4 Secrets are tagged

- [ ] `for e in dev prod; do aws secretsmanager list-secrets --filters Key=name,Values=portalai/$e/ --query "SecretList[?!(Tags[?Key=='Env'])].Name" --output text; done` prints nothing: every secret has an `Env` tag. — backend
- [ ] `aws secretsmanager list-secrets --filters Key=name,Values=portalai/prod/ --query 'SecretList[].Tags[?Key==\`Env\`].Value[]' --output text | tr '\t' '\n' | sort -u` → only `prod`, and likewise only `dev` for `portalai/dev/`. — backend

### 1.5 The snapshot prune would keep the right five (dry run, read-only)

- [ ] Run the prune step's query without the delete:
  ```bash
  aws rds describe-db-snapshots --db-instance-identifier portalai-prod --snapshot-type manual \
    --query "sort_by(DBSnapshots[?starts_with(DBSnapshotIdentifier, 'portalai-prod-premigrate-') && Status=='available'], &SnapshotCreateTime)[].DBSnapshotIdentifier" \
    --output text | tr '\t' '\n' | tail -n 5
  ```
  The output is the five newest, ending with the most recent release's snapshot. — backend

---

## §2 — After merge: the first tagged `deploy-dev` (plan slice 2)

- [ ] The `Deploy Dev` run for the merge commit is green end to end, including `verify-login` and E2E. If a stack failed, its CloudFormation events show an `AccessDenied` naming the missing action; file it with the template below. — backend
- [ ] `aws cloudformation describe-stacks --stack-name portalai-dev-cache --query 'Stacks[0].Tags'` → `Project=portalai` and `Env=dev`; the same for `portalai-dev-network`, `-database`, `-frontend`, `-site` and `-backend`. — backend
- [ ] `aws cloudformation describe-stacks --stack-name portalai-dns-email --query 'Stacks[0].Tags'` → `Env=shared`; the same for `portalai-dev-dns-certs` and `portalai-demo-toolpack`. — backend
- [ ] **Resources carry the tags:**
  - `aws elasticache list-tags-for-resource --resource-name arn:aws:elasticache:us-east-1:$ACCT:replicationgroup:portalai-dev-tls`
  - `aws rds list-tags-for-resource --resource-name arn:aws:rds:us-east-1:$ACCT:db:portalai-dev`

  Both include `Project` and `Env=dev`. — backend
- [ ] **A running API task carries the tags:**
  ```bash
  aws ecs describe-tasks --cluster portalai-dev --include TAGS \
    --tasks $(aws ecs list-tasks --cluster portalai-dev --service-name portalai-api-dev --query 'taskArns[0]' --output text) \
    --query 'tasks[0].tags'
  ```
  The result includes `Project=portalai`, `Env=dev` and the ECS-managed `aws:ecs:serviceName`. — backend
- [ ] The run's migrate and seed one-off tasks were tagged: the "Run database migrations" step's log shows the `run-task` call with `--tags`, and the step succeeded. — backend
- [ ] §1.2 still holds for dev after the deploy: no public IP, and the NAT is present. — backend

## §3 — About a day after §2: tag activation and the env split

- [ ] `aws ce list-cost-allocation-tags --tag-keys Project Env --query 'CostAllocationTags[].[TagKey,Status]'` lists both keys. If either is missing, wait and retry. — backend
- [ ] `aws ce update-cost-allocation-tags-status --cost-allocation-tags-status TagKey=Project,Status=Active TagKey=Env,Status=Active` succeeds, and the listing then shows both as `Active`. This is an account change; run it as `Admin`. — manual
- [ ] **Once Cost Explorer has data** (up to a day after activation):
  ```bash
  aws ce get-cost-and-usage --time-period Start=<yyyy-mm-01>,End=<tomorrow> --granularity MONTHLY \
    --metrics UnblendedCost --group-by Type=TAG,Key=Env
  ```
  The output shows groups `Env$dev`, `Env$prod` and `Env$shared`, plus `Env$` for spend from before activation. — backend
- [ ] The same query with `--filter '{"Dimensions":{"Key":"SERVICE","Values":["Amazon Elastic Container Service"]}}'` shows Fargate under `Env$dev` (and under `Env$prod` once §4 has run). — backend

## §4 — First prod release after merge (plan slice 5)

- [ ] **Before the release:** the prod stacks were tagged once as `Admin` (`docs/AWS_CLI_OPS.md` → one-time setup step 2) and each is `UPDATE_COMPLETE` with `Project=portalai` and `Env=prod`. Without this, the release fails at the database stack as dev's first tagged deploy did. — backend
- [ ] The `Deploy Prod` run for the release is green, including `verify-login`. — backend
- [ ] `aws ecs describe-task-definition --task-definition $(aws ecs describe-services --cluster portalai-prod --services portalai-api-prod --query 'services[0].taskDefinition' --output text) --query 'taskDefinition.[cpu,memory]'` → `"1024"`, `"4096"`. — backend
- [ ] In the prod QA org, import the largest supported file (a 40 MB CSV). The import job completes, and no API task stopped with exit code 137 (`aws ecs list-tasks --cluster portalai-prod --desired-status STOPPED`, then `describe-tasks`, shows no `OutOfMemoryError`). — manual
- [ ] The "Prune old pre-migration snapshots" step ran without a warning, and its log lists the deleted snapshots (18 on this first run). — backend
- [ ] `aws rds describe-db-snapshots --db-instance-identifier portalai-prod --snapshot-type manual --query "length(DBSnapshots[?starts_with(DBSnapshotIdentifier,'portalai-prod-premigrate-')])"` → `5`. — backend
- [ ] The newest pre-migration snapshot is tagged: `aws rds list-tags-for-resource --resource-name arn:aws:rds:us-east-1:$ACCT:snapshot:<newest id>` includes `Project=portalai` and `Env=prod`. — backend
- [ ] The automated backups are intact: `aws rds describe-db-instances --db-instance-identifier portalai-prod --query 'DBInstances[0].[BackupRetentionPeriod,LatestRestorableTime]'` → `14` and a time within the last few minutes. — backend
- [ ] §1.2 still holds for prod, and prod stacks and a running task carry `Env=prod` (the §2 checks with `prod`). — backend

## §5 — Error & edge cases

- [ ] **A missing tag permission fails closed.** If §2 or §4 hit `AccessDenied`, the failing stack's status is `UPDATE_ROLLBACK_COMPLETE` and the app still serves; `verify-login` passes on a re-run of the previous deploy. Record what happened, or "not hit". — manual
- [ ] **The prune can't over-delete.** Already proven by §1.1's simulation (prod role denied on an automated snapshot) and §1.5's selection. Confirm both were checked. — manual
- [ ] **Rollback for R1 is understood:** if a large import exits 137, set `Memory=8192` in `deploy-prod.yml` and release again. Nothing to run unless it happens. — manual

## §6 — A full month later

- [ ] From Cost Explorer, record the month's Fargate and RDS backup-storage spend against November's ($109.88 Fargate; $6.75 backup storage), and the measured savings of R1 and R7 in `docs/AWS_COST_ALERTING.discovery.md`, or as a comment on #1160 if the doc has been swept. — manual
- [ ] Decide whether to lower `MonthlyBudgetUsd` to about 1.2 × the new steady monthly spend (runbook: `docs/AWS_CLI_OPS.md` → "Cost alerting and allocation"). — manual

---

## Sign-off

- [ ] §1 verified before merge
- [ ] §2–§4 verified after merge and the first prod release
- [ ] §6 recorded
- [ ] <date + name> — confirmed

## Bug-filing template

Section: · Expected: · Got: · Repro (command and output): · Identifiers (stack, resource ARN without the account id, run URL):
