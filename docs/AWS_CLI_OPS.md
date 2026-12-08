# AWS CLI operations runbook

The **agent- and human-operable runbook** for AWS **auditing, troubleshooting, and logging** on Portal.ai environments — the runbook the [CLI Operations Charter](./CLI_OPERATIONS_CHARTER.md)'s AWS table points at (#224, epic #222). Every command here is non-interactive and emits machine-readable output.

**Boundary.** The AWS CLI's role here is **read/diagnostic** — logs, service health, resource inspection. **Infrastructure changes (provisioning, config, IaC) are not operated by hand — they run in CI** (see [Operator actions](#operator-actions-not-agent-auto) for the few mutating commands that exist, documented but never agent-auto). `local` has **no AWS surface** (it runs from `.env` / docker-compose); everything below applies to `app-dev` and to `prod`.

## Auth setup

Region is `us-east-1`. Two ways to get credentials:

### Ambient (humans / CI) — recommended
SSO, `AWS_PROFILE`, or CI OIDC. The IAM identity you assume **is** the per-env permission boundary. Confirm with:
```bash
aws sts get-caller-identity --output json
```

> **Safety model — the IAM identity is the gate, not the prompt.** The mutating ops (`ecs update-service`/`run-task`/`execute-command`, `cloudformation deploy`) are gated by **IAM**: run the agent/inspection path with a **read-only IAM identity** (the AWS-managed `ReadOnlyAccess`, or a scoped read policy — `logs:Get*`/`FilterLogEvents`, `ecs:Describe*`/`List*`, `rds:Describe*`, `cloudformation:Describe*`, `s3:List*`/`Get*`, `elasticloadbalancing:Describe*`) and AWS **rejects** any write. That server-side denial — **not** the `.claude` allowlist and **not** a Claude Code permission prompt — is the mutation-safety boundary. The allowlist only reduces prompts for *reads*, and prompting is bypassable per session mode. Write ops require assuming a separate **write** role + deliberate operator intent.

### Operator roles (#397) — the concrete read/write identities

This model is realized in `infra/cloudformation/iam.yml` (the account-global `portalai-iam` stack). There is one low-privilege IAM user, **`portalai-operator`**, whose *only* permission is `sts:AssumeRole` onto the per-env operator roles — so standing keys on a laptop are inert until a role is assumed (there is no SSO / Identity Center in the account):

| Role | Grants | Assume |
|---|---|---|
| `portalai-{dev,prod}-operator-read` | the read set above + `elasticache:Describe*` (`portalops cache status`) + `ssm`/`secretsmanager` reads on `portalai/{env}/*` + the env's RDS-managed master secret (`rds!db-…`, scoped by its `aws:rds:primaryDBInstanceArn` tag; `db url`/`psql`/`studio` compose from it) + the bastion tunnel (`ssm:StartSession`, env-isolated by the bastion's `Name` tag). That secret is the master credential, so the read role *can* write through the tunnel: the CLI's prod barrier + `--yes` is the DB-write guard, not IAM | the default inspection identity |
| `portalai-{dev,prod}-operator-write` | read **+** `ssm:PutParameter`, `secretsmanager:Put/CreateSecret` on `portalai/{env}/*`, `ecs:RunTask` + `iam:PassRole` for the one-off DB tasks, and `ecs:TagResource` on its env's tasks at launch only (`portalai-{env}-operator-tagging`, #1167) | assumed only for a mutation; **prod-write requires MFA** on `AssumeRole` |

```bash
# default: read-only inspection
eval "$(aws sts assume-role --role-arn arn:aws:iam::<acct>:role/portalai-dev-operator-read \
  --role-session-name ops --query Credentials --output json \
  | jq -r '"export AWS_ACCESS_KEY_ID=\(.AccessKeyId) AWS_SECRET_ACCESS_KEY=\(.SecretAccessKey) AWS_SESSION_TOKEN=\(.SessionToken)"')"
# a mutation: assume the write role instead (prod-write additionally needs --serial-number/--token-code MFA)
```

Or, once, put the four roles in `~/.aws/config` as profiles over the operator user's key (`[profile portalai-operator]` holds only `region`; its key lives in `~/.aws/credentials`). `~/.aws` is in the devcontainer's writable layer, so a **rebuild** loses it: re-add this block, and replace the key (create a new one, delete the old) since its secret can't be read back.

```ini
[profile portalai-dev-read]
role_arn = arn:aws:iam::<acct>:role/portalai-dev-operator-read
source_profile = portalai-operator
role_session_name = portalai-operator
region = us-east-1

[profile portalai-dev-write]
role_arn = arn:aws:iam::<acct>:role/portalai-dev-operator-write
source_profile = portalai-operator
role_session_name = portalai-operator
region = us-east-1

[profile portalai-prod-read]
role_arn = arn:aws:iam::<acct>:role/portalai-prod-operator-read
source_profile = portalai-operator
role_session_name = portalai-operator
region = us-east-1

[profile portalai-prod-write]
role_arn = arn:aws:iam::<acct>:role/portalai-prod-operator-write
source_profile = portalai-operator
role_session_name = portalai-operator
mfa_serial = arn:aws:iam::<acct>:mfa/<portalai-operator device>
region = us-east-1
```

Then `export AWS_PROFILE=portalai-dev-read` (or prefix one command with it). The JS SDK assumes the role from `source_profile` and refreshes it, so `portalops`/`portalai` keep working past the 1-hour session. prod-write needs an MFA code, which the SDK can't prompt for: in a real terminal, `eval "$(aws configure export-credentials --profile portalai-prod-write --format env)"` (prompts once). Those exported credentials last an hour; re-run on `ExpiredToken`.

The **deploy** roles (`github-cicd-deploy-{dev,prod}`, GitHub-OIDC) carry scoped policies from the same stack — no longer `AdministratorAccess`. CI never uses the operator user; it assumes its OIDC deploy role.

**Break-glass admin.** `Admin` (group `EBT_Administrator`) keeps `AdministratorAccess` for what the operator roles deliberately can't do: applying the `portalai-iam` stack and console-only account work. The same stack attaches `portalai-admin-require-mfa` to that group, which denies everything in a session without MFA except changing one's own password. MFA enrolment isn't exempt, so a session without MFA can't enrol its way past the gate: `Admin` keeps an enrolled device, and a lost one is recovered through root. Use `Admin` only from an MFA console sign-in, or CLI credentials derived from one; #397 records whether `aws login --remote` carries that MFA. Everyday inspection and mutations go through the operator roles, not `Admin`.

### Deploy roles (#1165): GitHub OIDC trust

CI deploys with two roles that GitHub Actions assumes through OIDC: `github-cicd-deploy-dev` (secret `AWS_ROLE_ARN`) and `github-cicd-deploy-prod` (secret `PROD_AWS_ROLE_ARN`). Their **trust** is owned by `infra/cloudformation/iam-deploy-roles.yml`, the `github-oidc-deploy-roles` stack. Their **permissions** stay in `iam.yml` (the app policies), `iam-deploy-infra.yml` (the infra policies, #1206) and `iam-tagging.yml`, which attach policies to them by name. The rule:

- **dev** trusts exactly `repo:EnterpriseBT/portal-ai:ref:refs/heads/main`, so only runs on `main` can assume it;
- **prod** trusts exactly `repo:EnterpriseBT/portal-ai:environment:prod`, so only jobs in the `prod` GitHub Environment can assume it, behind its required reviewers;
- both use `StringEquals`, never `StringLike` or a wildcard. #1165 found dev trusting `…:refs/heads/main*`, which let any branch named `main-*` deploy.

`deploy-parity.test.ts` fails CI if either trust widens. Change a deploy role's trust **only through this stack**; an edit in the console is drift that `aws cloudformation detect-stack-drift --stack-name github-oidc-deploy-roles` reports.

The roles predate the stack and are **imported**, once, as `Admin`. Both roles carry `DeletionPolicy: Retain`, so removing the stack never deletes them.

1. Read the live roles first: `aws iam get-role --role-name github-cicd-deploy-dev` (and `-prod`). Their `Path`, `MaxSessionDuration`, `Description` and trust must match the template, which copies them as read on 2026-12-02; if a role has changed since, update the template first, so the import changes nothing. Note `aws iam list-attached-role-policies` for each.
2. Create the import change set:
   ```bash
   aws cloudformation create-change-set --change-set-type IMPORT \
     --stack-name github-oidc-deploy-roles --change-set-name import-deploy-roles \
     --template-body file://infra/cloudformation/iam-deploy-roles.yml \
     --capabilities CAPABILITY_NAMED_IAM \
     --resources-to-import '[{"ResourceType":"AWS::IAM::Role","LogicalResourceId":"DeployRoleDev","ResourceIdentifier":{"RoleName":"github-cicd-deploy-dev"}},{"ResourceType":"AWS::IAM::Role","LogicalResourceId":"DeployRoleProd","ResourceIdentifier":{"RoleName":"github-cicd-deploy-prod"}}]'
   ```
3. `aws cloudformation describe-change-set --stack-name github-oidc-deploy-roles --change-set-name import-deploy-roles`: every change is `Import`, with no `Modify`. Then `execute-change-set`.
4. `detect-stack-drift`: both roles are `IN_SYNC`, and `list-attached-role-policies` matches step 1.
5. Tag the stack afterwards, since an import can't add tags (`--tags` on the import change set fails: "you cannot modify or add [Tags]"): `aws cloudformation update-stack --stack-name github-oidc-deploy-roles --use-previous-template --capabilities CAPABILITY_NAMED_IAM --tags Key=Project,Value=portalai Key=Env,Value=shared`. Stack tags propagate, so this also tags the two roles.

Later trust changes are ordinary `aws cloudformation deploy` runs of the same template, as `Admin` (a deploy role can't change its own trust).

#### Guard and boundaries (#1191)

The deploy roles' grants in `iam.yml` and `iam-deploy-infra.yml` are scoped by the prefix `portalai-*`. Two kinds of policy in the same `github-oidc-deploy-roles` stack keep each deploy role inside what its own deploys create. Being in that stack puts them out of every deploy grant.

- **`github-oidc-deploy-guard-{dev,prod}`** is attached to its environment's deploy role. Every statement is a Deny, and a Deny wins over any Allow. It denies:
  - writes to the IAM that governs the deploy and operator identities and the admin MFA policy, and to the stack's own roles and policies;
  - changes to the account stacks only Admin applies (`portalai-iam`, `portalai-iam-tagging`, `portalai-iam-deploy-infra`, `portalai-cost`);
  - the other environment's stacks and IAM. Prod is also denied `portalai-dns-email` and `portalai-demo-toolpack`, which only `deploy-dev` deploys;
  - the other environment's secrets, including its RDS master secret. RDS names that `rds!<id>`, with no environment, but tags it with its database, and the deny matches the tag;
  - changing any role's trust (`iam:UpdateAssumeRolePolicy`). A boundary caps what a role does, never who may assume it; a template trust change goes through Admin;
  - attaching any managed policy except those the app templates attach;
  - creating a role, giving a role an inline or managed policy, or setting its boundary, unless the boundary is the environment's own (`DenyUnboundedRoleWrites`). A role without a boundary can't be given policies;
  - removing any role's boundary (`DenyBoundaryRemoval`).
- **`github-oidc-deploy-boundary-setter-{dev,prod}`** lets the deploy role put its own environment's boundary on that environment's app roles (`portalai-<env>-*`; dev's also covers the shared `portalai-demo-toolpack-*` role, which only `deploy-dev` deploys), and no other boundary.
- **`github-oidc-deploy-app-boundary-{dev,prod}`** is the permissions boundary for the roles the app templates create. It caps a role at its own environment's:
  - uploads bucket;
  - `portalai/<env>/` parameters and secrets;
  - RDS secret, matched by its database tag;
  - image pull, logs and SSM sessions.

  Every app role carries it (step 2), and the guard requires it on every role write (step 3), so no deploy can give an app role more than its environment's boundary allows.
- **A known limit:** `iam:CreateRole` sets a new role's trust, and IAM has no condition key for it. A role a deploy creates may trust anyone, but it is capped by the boundary.

`deploy-parity.test.ts` derives the governing names, the deploy actions and the app attachments from the templates. An addition that escapes the guard or a boundary fails CI.

**Rollout**, as `Admin`, one step at a time:
1. **Apply the stack:** `aws cloudformation deploy --stack-name github-oidc-deploy-roles --template-file infra/cloudformation/iam-deploy-roles.yml --capabilities CAPABILITY_NAMED_IAM --tags Key=Project,Value=portalai Key=Env,Value=shared`. Review the change set first: the policies are added, and the roles are unchanged. Then run the simulator checks below and re-run the latest `deploy-dev`.
2. **The app templates set the boundary** on every role they create, naming it by ARN (`github-oidc-deploy-app-boundary-<env>`). `deploy-dev` carries it to dev, and the next prod release to prod. Check with `aws iam get-role --role-name portalai-<env>-task-role --query Role.PermissionsBoundary`.
3. **The guard requires the boundary** on role writes. Apply only once every app role in both environments shows its boundary (`get-role`, as in step 2): a write to a role without one is refused, failing that environment's deploy. Then turn on termination protection for the account stacks: `aws cloudformation update-termination-protection --enable-termination-protection --stack-name <portalai-iam|portalai-iam-tagging|portalai-iam-deploy-infra|portalai-cost>`.

**Simulator checks.** Run `aws iam simulate-principal-policy --policy-source-arn <deploy role ARN> --action-names <action> --resource-arns <ARN>` for each deploy role.

| Expect | Check |
|---|---|
| `explicitDeny` | an IAM write on an operator role or policy |
| `explicitDeny` | an IAM write on a `portalai-deploy-*` policy |
| `explicitDeny` | a stack write on `portalai-iam` |
| `explicitDeny` | a stack write on `portalai-iam-deploy-infra` |
| `explicitDeny` | a stack write on the other environment's backend stack |
| `explicitDeny` | an IAM write on the other environment's task role |
| `explicitDeny` | `iam:AttachRolePolicy` with `iam:PolicyARN` = `AdministratorAccess` (pass it with `--context-entries`) |
| `explicitDeny` | `secretsmanager:GetSecretValue` on the other environment's `portalai/<other>/` secret |
| `explicitDeny` | `secretsmanager:GetSecretValue` on the other environment's `rds!…` secret (pass the `aws:ResourceTag/aws:rds:primaryDBInstanceArn` tag with `--context-entries`) |
| `explicitDeny` | `iam:UpdateAssumeRolePolicy` on its own task role |
| `explicitDeny` | `iam:CreateRole`, `iam:PutRolePolicy` or `iam:AttachRolePolicy` without `iam:PermissionsBoundary` = its own boundary (pass it with `--context-entries`) |
| `explicitDeny` | `iam:PutRolePermissionsBoundary` with the other environment's boundary |
| `explicitDeny` | `iam:DeleteRolePermissionsBoundary` on its own task role |
| `explicitDeny` | `cloudformation:UpdateTerminationProtection` on `portalai-iam` |
| `allowed` | a stack write on the environment's own backend stack |
| `allowed` | an IAM write on its own task role |
| `allowed` | `iam:AttachRolePolicy` of its own task policy, with its own boundary |
| `allowed` | `iam:CreateRole` and `iam:PutRolePermissionsBoundary` with its own boundary |
| `allowed` | `secretsmanager:GetSecretValue` on its own `rds!…` secret (its own database tag) |

**Revert** a guard that blocks a legitimate deploy: `aws iam detach-role-policy --role-name github-cicd-deploy-<env> --policy-arn <guard ARN>`, then fix the statement and re-apply.

### Deploy-infra policies (#1206): out of `iam.yml`

The deploy roles' infra policies, `portalai-deploy-{dev,prod}-infra`, live in `infra/cloudformation/iam-deploy-infra.yml`, the `portalai-iam-deploy-infra` stack. `iam.yml` had reached CloudFormation's 51,200-byte inline-template limit. Like `portalai-iam`, the stack is applied only by `Admin`, and the guard denies every deploy role a write to it. Both policies carry `DeletionPolicy: Retain`. On a fresh account it is an ordinary `deploy` (setup step 1).

The same stack holds `portalai-deploy-{dev,prod}-email` (#1184): the SES configuration set, bounce topic and subscription each env's backend stack owns, plus, for dev, the shared `mail.portalsai.io` identity in `portalai-dns-email`. They are separate policies because the infra ones sit at IAM's 6,144-character limit. Admin applies the stack before the first deploy that carries the email resources, or that deploy fails with AccessDenied. The API task's `ses:SendEmail` also needs the env's app boundary (`github-oidc-deploy-app-boundary-<env>`, `SesSend`, in `github-oidc-deploy-roles`) applied first: without it the deploy succeeds but every send is refused, and invitations report the email as not delivered.

The policies were created by `portalai-iam`, so they moved stacks once, as `Admin`, by retain, release and import. Their names, documents and attachments never changed, and the deploy roles held them throughout. Run it in one sitting.

**It must finish before the #1206 PR merges.** `main`'s `iam.yml` no longer holds the two policies. Until step 2 has run, the live `portalai-iam` template carries no `Retain` on them, so any `portalai-iam` apply from `main` deletes `portalai-deploy-{dev,prod}-infra`. That includes setup step 7's re-tag. Both deploy roles would then lose their CloudFormation, IAM, EC2, ELB and S3 rights, and every deploy would fail with AccessDenied.

Before running any `portalai-iam` apply, check that `aws cloudformation get-template --stack-name portalai-iam` no longer lists `DeployDevInfraPolicy`.

The step-2 template is the pre-#1206 `iam.yml` with two lines added under `Type: AWS::IAM::ManagedPolicy` on `DeployDevInfraPolicy` and `DeployProdInfraPolicy`: `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`. The PR's commits (`refs/pull/<n>/head`) hold it and the step-3 template.

0. **Baseline.** For each env, record:
   - the policy's default version: `aws iam get-policy --policy-arn arn:aws:iam::<account>:policy/portalai-deploy-<env>-infra --query Policy.DefaultVersionId`;
   - its document: `aws iam get-policy-version --version-id <id>`;
   - the role's policies: `aws iam list-attached-role-policies --role-name github-cicd-deploy-<env>`;
   - the simulator checks above.
1. **Guard:** apply `github-oidc-deploy-roles` (see "Guard and boundaries"). The change set modifies only the two guard policies.
2. **Retain:** apply `portalai-iam` from the commit that adds `Retain` (`git show <sha>:infra/cloudformation/iam.yml > /tmp/iam.yml`; `aws cloudformation deploy --stack-name portalai-iam --template-file /tmp/iam.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared`, and the same for step 3). Nothing is replaced or removed.
3. **Release:** apply `portalai-iam` from the commit that removes the policies, with `--no-execute-changeset` first.
   - **Before executing:** the change set holds exactly two `Remove`s, the infra policies, and `aws cloudformation get-template --stack-name portalai-iam` shows `DeletionPolicy: Retain` on both.
   - **After executing:** `get-policy` still succeeds, and the attachments match step 0.
4. **Import** into the new stack:
   ```bash
   aws cloudformation create-change-set --change-set-type IMPORT \
     --stack-name portalai-iam-deploy-infra --change-set-name import-deploy-infra \
     --template-body file://infra/cloudformation/iam-deploy-infra.yml \
     --capabilities CAPABILITY_NAMED_IAM \
     --resources-to-import '[{"ResourceType":"AWS::IAM::ManagedPolicy","LogicalResourceId":"DeployDevInfraPolicy","ResourceIdentifier":{"PolicyArn":"arn:aws:iam::<account>:policy/portalai-deploy-dev-infra"}},{"ResourceType":"AWS::IAM::ManagedPolicy","LogicalResourceId":"DeployProdInfraPolicy","ResourceIdentifier":{"PolicyArn":"arn:aws:iam::<account>:policy/portalai-deploy-prod-infra"}}]'
   ```
   `describe-change-set` must show every change as `Import`, with no `Modify`. Then run `execute-change-set`.
5. **Verify:**
   - `detect-stack-drift` on `portalai-iam-deploy-infra` reports both policies `IN_SYNC`;
   - the default version, document and attachments all match step 0 (a new version means the import changed the policy: stop and compare);
   - the simulator checks give the same results.
6. **Tag and protect.** An import can't add tags. Run `aws cloudformation update-stack --stack-name portalai-iam-deploy-infra --use-previous-template --capabilities CAPABILITY_NAMED_IAM --tags Key=Project,Value=portalai Key=Env,Value=shared`, then `update-termination-protection --enable-termination-protection`.
7. **Guard holds:** `simulate-principal-policy` for each deploy role, `cloudformation:UpdateStack` and `cloudformation:DeleteStack` on `arn:aws:cloudformation:<region>:<account>:stack/portalai-iam-deploy-infra/x`, returns `explicitDeny`.
8. **Re-run the latest `deploy-dev`**; it stays green.

**Revert:**
- **Before step 3:** re-apply the earlier `iam.yml` with `deploy`. The policies are still in the stack.
- **After step 3, before step 4:** never run a plain `deploy`. It tries to create policies that already exist and fails with `EntityAlreadyExists`. Re-import them into `portalai-iam` instead: run the step-4 `IMPORT` command with `--stack-name portalai-iam` and the step-2 template. Every change must be `Import`.
- **If step 4 fails:** the policies stay live and attached, just unmanaged. Fix the template to match, then retry.

### Agent / devcontainer path
Plain `aws login` here redirects to an ephemeral **localhost** callback the host browser can't reach → a **400 on redirect**. Use the cross-device flow instead:
```bash
aws configure set region us-east-1          # once
aws login --remote                          # run in a REAL interactive terminal
# → open the printed https://…/authorize URL, sign in, paste the code back
```
To feed the AWS **JS SDK** (what `portalops`/`portalai` use), bridge the session into env vars:
```bash
eval "$(aws configure export-credentials --format env)"
```
Temporary credentials last **~15 min** — on `ExpiredToken` / `NoCredentials`, re-run the `export-credentials` line (or `aws login --remote` if the session itself lapsed).

## Invariants

- **Machine-readable:** pass `--output json` (or a `--query`) on every read.
- **Env → `envName`:** `app-dev` → `dev`, `prod` → `prod` (`local` has no AWS surface).
- **Naming formula** (derive any env's identifiers):
  - ECS cluster — `portalai-${envName}`
  - ECS service / task family — `portalai-api-${envName}`
  - CloudWatch log group — `/ecs/portalai-api-${envName}`
  - CloudFormation stacks — `portalai-${envName}-<component>`

## Identifier reference (app-dev, verified)

| Resource | Runtime id |
|---|---|
| ECS cluster | `portalai-dev` |
| ECS service / task family | `portalai-api-dev` (container `api`, port 3001) |
| CloudWatch log group | `/ecs/portalai-api-dev` |
| S3 upload bucket | `portalai-dev-uploads` — ⚠️ **not** `portalai-uploads-dev` (a stray bucket; the app uses `-dev-uploads`) |
| ALB target group | `portalai-dev-api-tg` |
| RDS instance | `portalai-dev` (Postgres 17) |
| ElastiCache (Redis) | `portalai-dev-tls`: encrypted at rest and in transit, refuses plaintext, reached over `rediss://` (#852; the plaintext `portalai-dev` was removed in #872). `portalops cache status --env app-dev` shows it |
| CloudFormation stacks | `portalai-dev-{backend,network,database,cache,dns-certs,frontend,bastion}` |

## Logging operations

### Tail live API logs
```bash
aws logs tail /ecs/portalai-api-dev --since 10m --format short   # add --follow to stream
```

### Search logs over a window
```bash
aws logs filter-log-events \
  --log-group-name /ecs/portalai-api-dev \
  --filter-pattern ERROR \
  --start-time <epoch-ms>
```
The API logs JSON (pino) — filter on fields with a pattern like `'{ $.level = "error" }'`. ⚠️ app-dev tasks log `"env":"production"` (their `NODE_ENV`), so an `env`-field filter will **not** separate app-dev from prod; scope by log group instead.

## Maintenance / diagnostic operations

### Service health / running count
```bash
aws ecs describe-services --cluster portalai-dev --services portalai-api-dev \
  --query "services[].{status:status,desired:desiredCount,running:runningCount,pending:pendingCount}" --output json
```

### List tasks (get a task id)
```bash
aws ecs list-tasks --cluster portalai-dev --service-name portalai-api-dev --output json
```

### Inspect the deployed task definition (image / revision / env)
```bash
aws ecs describe-task-definition --task-definition portalai-api-dev --output json
```

### ALB target health
```bash
TG=$(aws elbv2 describe-target-groups --names portalai-dev-api-tg --query "TargetGroups[0].TargetGroupArn" --output text)
aws elbv2 describe-target-health --target-group-arn "$TG" --output json
```

### RDS instance status
```bash
aws rds describe-db-instances \
  --query "DBInstances[?contains(DBInstanceIdentifier,'portalai')].{id:DBInstanceIdentifier,status:DBInstanceStatus,engine:Engine}" --output json
```

### CloudFormation stack status / outputs
```bash
aws cloudformation describe-stacks --stack-name portalai-dev-backend --output json
```

### Inspect uploaded files
```bash
aws s3 ls s3://portalai-dev-uploads/
```
Secret **values** are not CLI-readable (Secrets Manager policy blocks `get-secret-value`) — use `portalops vars get <KEY> --env app-dev` for config values. Likewise, **injecting** a secret into the running task is not a single CLI command — it needs a `ValueFrom` mapping in `infra/cloudformation/backend.yml` (CI/IaC), per the charter's finding (a). `portalops vars set` owns the value; deploy/IaC owns wiring it into the task def.

## Operator actions (not agent-auto)

These mutate or open an interactive session. Per the [safety model](#auth-setup), the gate is **IAM**: a read-only IAM identity can't run them (AWS denies the write); they require a **write** role + deliberate operator intent, and provisioning proper belongs in CI/IaC. They are **never** in the agent allowlist — but do not treat the absence of a prompt as safety.

```bash
# Shell into a running task (debug)
aws ecs execute-command --cluster portalai-dev --task <task-id> --container api --interactive --command "/bin/sh"
# Force a redeploy / restart
aws ecs update-service --cluster portalai-dev --service portalai-api-dev --force-new-deployment
# Ad-hoc one-off task (e.g. migration)
aws ecs run-task --cluster portalai-dev --task-definition portalai-api-dev --overrides <json>
# Deploy an infra stack (normal path is CI)
# Always pass the stack's tags: a deploy without --tags can drop them (#1160)
aws cloudformation deploy --stack-name portalai-dev-backend --template-file infra/cloudformation/backend.yml --tags Project=portalai Env=dev
```

## Auditing AWS operations

Who ran what is recorded by **CloudTrail** (the charter's AWS-side audit path):
```bash
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventName,AttributeValue=UpdateService \
  --start-time <iso8601> --output json
```

## Cost alerting and allocation

Spend is watched by one account-level stack, `portalai-cost` (`infra/cloudformation/cost.yml`, #1160). It holds a monthly budget, a per-service anomaly monitor and the `portalai-cost-alerts` SNS topic that both email through. Spend is split by environment with two cost-allocation tags that every PortalsAI stack carries: `Project=portalai` and `Env=dev|prod|shared`.

The operator CLIs' one-off ECS tasks (`runApiTask`: `portalai org delete`, `demo delete`, `portalops db seed`, `db upgrade`, `jobs redispatch`) launch with the same two tags (#1167). ECS refuses a tagged launch without `ecs:TagResource`, so each operator write role holds `portalai-<env>-operator-tagging`. That policy lives in `portalai-iam-tagging`, and the role lists it in `iam.yml` by importing its ARN, so CloudFormation refuses a `portalai-iam` apply before `portalai-iam-tagging`'s, and the deletion of a policy still in use. A role without it still runs the one-off, untagged, with a warning naming the policy.

### Where alerts go

The topic has one email subscription. Its address is a deploy-time parameter (`AlertEmail`) and is never committed, because this repo is public. An unconfirmed subscription sends nothing, so check it is `Confirmed`:

```bash
aws sns list-subscriptions-by-topic --topic-arn "$(aws cloudformation describe-stacks --stack-name portalai-cost \
  --query "Stacks[0].Outputs[?OutputKey=='CostAlertsTopicArn'].OutputValue" --output text)"
```

**What fires:**
- the budget at 80% and 100% of actual spend, and at 100% of forecast spend;
- an anomaly on any service whose impact is at least $20.

### Changing the address or a threshold

`portalai-cost` is applied by hand with the `Admin` identity (MFA), like `portalai-iam`: no workflow deploys it, and the deploy roles hold no Budgets, Cost Explorer or SNS permissions.

```bash
# Change a threshold. Omitting AlertEmail keeps the stored address.
aws cloudformation deploy --stack-name portalai-cost --template-file infra/cloudformation/cost.yml \
  --parameter-overrides MonthlyBudgetUsd=340 \
  --tags Project=portalai Env=shared --no-fail-on-empty-changeset
```

- **Thresholds:** the parameters are `MonthlyBudgetUsd` (default 400) and `AnomalyImpactUsd` (20).
- **Budget level:** set it to about 1.2 × the steady monthly spend, so the 80% alert fires only on drift.
- **A new address:** pass `AlertEmail=<address>`, then confirm from the email AWS sends to it.

### One-time setup (per account)

Run these in order with the `Admin` identity:

1. **Apply the tagging permissions (`portalai-iam-tagging`), before any `portalai-iam` apply.** The stack holds the deploy roles' tag rights and the operator write roles' one-off tagging policies (#1167). `portalai-iam` imports those policies' ARNs, so CloudFormation refuses it until this stack exists.
   ```bash
   aws cloudformation deploy --stack-name portalai-iam-tagging --template-file infra/cloudformation/iam-tagging.yml \
     --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-fail-on-empty-changeset
   ```
   **Then apply the deploy roles' infra policies (`portalai-iam-deploy-infra`, #1206).**
   - **After `github-oidc-deploy-roles`:** the policies attach by name to `github-cicd-deploy-{dev,prod}`, so those roles must already exist.
   - **No order with `portalai-iam`:** none relative to `portalai-iam` or `portalai-iam-tagging`.
   - **Fresh account only:** on an account that predates #1206, use the one-time import under "Deploy-infra policies (#1206)" instead.
   ```bash
   aws cloudformation deploy --stack-name portalai-iam-deploy-infra --template-file infra/cloudformation/iam-deploy-infra.yml \
     --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-fail-on-empty-changeset
   ```
2. **Tag each env's stacks once, as `Admin`, before CI's first tagged deploy to that env.**
   - **Why `Admin`:** adding tags updates every resource in a stack. For the database instance (and likely the cache's replication group and CloudFront) CloudFormation does that through the service's general modify call (`rds:ModifyDBInstance`), which the deploy roles deliberately lack. Without this step the database stack fails, and its rollback fails too, leaving `UPDATE_ROLLBACK_FAILED` (#1160: recover with `aws cloudformation continue-update-rollback` as `Admin`).
   - **After it:** CI's `--tags` match what is already there, so its change sets are empty and need no modify rights.
   - **Which stacks:** `database`, `cache`, `frontend` and `site`, whose resources the deploy roles can't tag through CloudFormation. `network`, `bastion` and `backend` can be left to CI, whose roles hold the EC2, IAM, ECS, ELB, Logs, KMS, ECR and S3 tag rights. Leaving them also keeps two side effects in a release:
     - the bastion's AMI refresh, which replaces the instance;
     - the backend's new task-definition revision. In the change set it shows as `Replacement`, and the service update rolls out the same image.
   - **Use the templates the env runs:** `main` for app-dev; for prod, the release tag it runs. A change set built from `main` would also carry infra merged since that release. Write each template out first:
     ```bash
     REF=main   # prod: the deployed tag, e.g. REF=$(gh release view --json tagName -q .tagName)
     for s in database cache frontend site; do git show "$REF:infra/cloudformation/$s.yml" > /tmp/$s.yml; done
     ```
   - **Preview first, then execute.** Create each change set without executing it. Execute only when every change is a tag-only `Modify` with no replacement; if it holds anything else, stop and investigate:
     ```bash
     for s in database cache frontend site; do
       aws cloudformation deploy --stack-name portalai-<env>-$s --template-file /tmp/$s.yml \
         --tags Project=portalai Env=<env> --no-execute-changeset
     done
     # inspect each with: aws cloudformation describe-change-set --change-set-name <arn> --include-property-values
     # then: aws cloudformation execute-change-set --change-set-name <arn>; aws cloudformation wait stack-update-complete --stack-name <stack>
     ```
   - **Parameters:** existing values are reused, so with the env's own templates the change set holds tags only.
3. **Delete any console-made budget and service anomaly monitor.** AWS allows one SERVICE-dimension monitor per account, so a console monitor blocks the stack's. List them with `aws budgets describe-budgets --account-id <id>` and `aws ce get-anomaly-monitors`. Delete with `aws budgets delete-budget`, then `aws ce delete-anomaly-subscription` before `aws ce delete-anomaly-monitor`.
4. **Deploy `portalai-cost`** with `--parameter-overrides AlertEmail=<address>`.
5. **Confirm the subscription** from the email, then send a test:
   ```bash
   aws sns publish --topic-arn <CostAlertsTopicArn> --subject "Portals AI cost alerts: test" --message "Test message."
   ```
6. **Tag the secrets.** `portalops vars set` tags secrets it creates; this tags the ones that already exist:
   ```bash
   for env in dev prod; do
     for arn in $(aws secretsmanager list-secrets --filters Key=name,Values=portalai/$env/ --query 'SecretList[].ARN' --output text); do
       aws secretsmanager tag-resource --secret-id "$arn" --tags Key=Project,Value=portalai Key=Env,Value=$env
     done
   done
   ```
7. **Tag `portalai-iam`** by re-applying it with `--tags Project=portalai Env=shared`. `portalai-iam-deploy-infra` takes the same tags.
8. **Activate the tags for cost allocation, after the first tagged deploy.** Billing only knows a key about 24 hours after a deploy first applies it, and activating an unknown key fails. So run this a day after the first `deploy-dev` that carries `--tags`:
   ```bash
   aws ce list-cost-allocation-tags --tag-keys Project Env --query 'CostAllocationTags[].[TagKey,Status]' --output text
   aws ce update-cost-allocation-tags-status --cost-allocation-tags-status TagKey=Project,Status=Active TagKey=Env,Status=Active
   ```
   If the first command lists neither key, wait and retry.

### Reading the split

In Cost Explorer, group by tag `Env` with monthly granularity:

```bash
aws ce get-cost-and-usage --time-period Start=<yyyy-mm-01>,End=<next-month-01> --granularity MONTHLY \
  --metrics UnblendedCost --group-by Type=TAG,Key=Env
```

`Env$` (no value) is spend from before the tags were active, or from resources outside the PortalsAI stacks. The tags don't apply retroactively. `shared` is the DNS, certificate, demo-toolpack, IAM and cost stacks, which both environments use. Fixed per-environment costs are in `docs/TIER_PRICING_MODEL.md` §2.

## prod

`prod` is a first-class environment: it is in the CLI registry, and its guards are enforced in code — destructive operations are refused outright (exit `6`), non-destructive mutations require `--yes --confirm-prod` (exit `5` without).

Its commands derive from the [naming formula](#invariants) with `envName=prod` — cluster `portalai-prod`, log group `/ecs/portalai-api-prod`, stack `portalai-prod-backend`. Read/diagnostic commands are safe; **any mutation runs through CI**, never by hand.

Commands that need resources only return data once those resources exist. Standing them up is an operator act, not a deploy: see `docs/PROD_PROVISIONING.runbook.md` (accounts, secrets, the database bootstrap) and `docs/PROD_DEPLOY.runbook.md` (cutting a release, the first-deploy path, rollback).
