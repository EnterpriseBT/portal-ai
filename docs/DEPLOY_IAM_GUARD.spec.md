# Deploy IAM guard — Spec

This spec pins the guard and boundary policies that keep each GitHub OIDC deploy role inside what its own deploys create. It also pins the app-template changes, the tests and the three-step rollout. Discovery: `docs/DEPLOY_IAM_GUARD.discovery.md`. Issue: [#1191](https://github.com/EnterpriseBT/portal-ai/issues/1191).

## Key decisions (flag for review)

1. **Explicit-Deny guard policies, one per environment.** `github-oidc-deploy-guard-dev` attaches to `github-cicd-deploy-dev`, and `github-oidc-deploy-guard-prod` to `github-cicd-deploy-prod`. They are owned by the `github-oidc-deploy-roles` stack (#1165): outside `portalai-*`, so out of every deploy grant. A Deny overrides the broad `Allow`s in `iam.yml`, which stays unchanged.
2. **Permissions boundaries, one per environment.** `github-oidc-deploy-app-boundary-dev` and `-prod` are owned by the same stack and set on every role the app templates create. The guard requires them on role writes.
   - A boundary caps a role at the intersection of its policies and the boundary. Whatever a deploy writes into an app role, the role can do no more than the boundary allows.
3. **Per-environment scoping everywhere.** Each boundary allows only its environment's buckets, parameters and secrets. Each guard denies the other environment's stacks and IAM.
4. **Rollout in three steps,** each verified with `aws iam simulate-principal-policy` and a deploy:
   - **(1)** The guard without the boundary requirement, and the boundaries. Admin applies `github-oidc-deploy-roles`.
   - **(2)** The app templates set `PermissionsBoundary`: `deploy-dev`, then prod at the next release.
   - **(3)** The guard requires the boundary. Admin applies, then termination protection goes on `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`.
5. **Fails closed.** A too-broad guard shows up as `AccessDenied` in a deploy log. Revert by detaching the guard policy, which is one Admin call.
6. **Public wording.** Templates, docs, commits and the PR state what is denied and why. They do not narrate how the earlier grants could be misused.

## Scope

### In scope

- `infra/cloudformation/iam-deploy-roles.yml`: four new managed policies.
- `backend.yml`, `bastion.yml` and `demo-toolpack.yml`: a `PermissionsBoundary` on each role, plus a parameter carrying the boundary ARN.
- The deploy workflows pass that parameter.
- `deploy-parity.test.ts` guards.
- `docs/AWS_CLI_OPS.md` and `docs/PROD_DEPLOY.runbook.md`.
- The `kind: none` release note.

### Out of scope

- **Narrowing `iam.yml`'s `Allow`s to exact names.** That's a follow-up ticket.
- **Moving app roles into an Admin stack.**
- **Simulator checks in CI**, since they would need AWS credentials in CI.
- **The shared `rds!*` secret pattern.** RDS-managed secret names don't carry the environment, so both environments' task policies already allow `secret:rds!*`. The boundaries keep that pattern rather than break the app. Scoping it to each environment's own RDS secret ARN is a follow-up ticket.

## Surface

### `infra/cloudformation/iam-deploy-roles.yml`

New resources alongside `DeployRoleDev` and `DeployRoleProd`. Each policy is attached through its own `Roles:` list, never through the roles' `ManagedPolicyArns`. All names are outside `portalai-*`.

**`AppBoundaryDev` / `AppBoundaryProd`** (`AWS::IAM::ManagedPolicy`):
- **Names:** `ManagedPolicyName: github-oidc-deploy-app-boundary-<env>`, attached to no role. Their ARNs are stack outputs: `AppBoundaryDevArn` and `AppBoundaryProdArn`.
- **Each allows only the following, and nothing else.**

| Sid | Actions | Resources |
|---|---|---|
| `Uploads` | `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:ListBucket` | `arn:aws:s3:::portalai-<env>-uploads`, `…/*` |
| `Params` | `ssm:GetParameters` | `parameter/portalai/<env>/*` |
| `Secrets` | `secretsmanager:GetSecretValue` | `secret:portalai/<env>/*`, `secret:rds!*` |
| `ExecPull` | the actions of `AmazonECSTaskExecutionRolePolicy` (ECR pull, `logs:CreateLogStream`, `logs:PutLogEvents`) | `*` |
| `SessionChannel` | `ssmmessages:CreateControlChannel`, `CreateDataChannel`, `OpenControlChannel`, `OpenDataChannel` | `*` |
| `InstanceCore` | the actions of `AmazonSSMManagedInstanceCore` | `*` |
| `LambdaLogs` | the actions of `AWSLambdaBasicExecutionRole` | `*` (dev only; `demo-toolpack` is dev-only) |

- **The three AWS-managed policies** are copied action-for-action from their default versions, read during implementation with `aws iam get-policy-version`. The version id is recorded in a comment next to each statement.

**`GuardDev` / `GuardProd`** (`AWS::IAM::ManagedPolicy`):
- **Names:** `ManagedPolicyName: github-oidc-deploy-guard-<env>`, with `Roles: [github-cicd-deploy-<env>]`.
- **Every statement is `Effect: Deny`.** `<other>` below is the other environment.

1. **`DenyGoverningIam`.**
   - **Actions:** `IAM_WRITE`, every IAM write action the deploy policies grant, plus `iam:PassRole`. That's the `IamManageStackRoles` list (`iam.yml:675-701`), `iam:TagPolicy`, `iam:UntagPolicy` and `iam:UntagInstanceProfile`.
   - **Resources:**
     - `role/portalai-*-operator-*`;
     - `policy/portalai-*-operator-*`, `policy/portalai-operator-assume`, `policy/portalai-admin-require-mfa`, `policy/portalai-deploy-*`;
     - `role/github-*`, `policy/github-*`, so the deploy roles and these policies cover themselves.
2. **`DenyAccountStacks`.**
   - **Actions:** `STACK_WRITE`: `cloudformation:CreateStack`, `UpdateStack`, `DeleteStack`, `CreateChangeSet`, `ExecuteChangeSet`, `DeleteChangeSet`, `SetStackPolicy`, `UpdateTerminationProtection`, `TagResource`.
   - **Resources:** `stack/portalai-iam/*`, `stack/portalai-iam-tagging/*`, `stack/portalai-cost/*`.
3. **`DenyOtherEnvStacks`.**
   - **Actions:** `STACK_WRITE`.
   - **Resources:** `stack/portalai-<other>-*/*`. For prod, also `stack/portalai-dns-email/*` and `stack/portalai-demo-toolpack/*`, which only `deploy-dev` deploys.
4. **`DenyOtherEnvIam`.**
   - **Actions:** `IAM_WRITE`.
   - **Resources:** `role/portalai-<other>-*`, `policy/portalai-<other>-*`, `instance-profile/portalai-<other>-*`. For prod, also `role/portalai-demo-toolpack-*`.
5. **`DenyForeignAttach`.**
   - **Actions:** `iam:AttachRolePolicy`.
   - **Resource:** `*`.
   - **Condition:** `ArnNotEquals iam:PolicyARN` the allow-list:
     - `policy/portalai-<env>-task-policy`, `policy/portalai-<env>-task-execution-policy`;
     - `arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy`;
     - `arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore`;
     - `arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole` (dev only).
6. **`DenyUnboundedRoleWrites`** (rollout step 3; absent until then).
   - **Actions:** `iam:CreateRole`, `iam:PutRolePolicy`, `iam:AttachRolePolicy`, `iam:PutRolePermissionsBoundary`.
   - **Resource:** `role/*`.
   - **Condition:** `StringNotEquals iam:PermissionsBoundary` the `<env>` boundary's ARN.
7. **`DenyBoundaryRemoval`** (rollout step 3).
   - **Actions:** `iam:DeleteRolePermissionsBoundary`.
   - **Resource:** `role/*`.

**Added in code review (PR #1193):**
- **`DenyOtherEnvSecrets`:** `secretsmanager:*` on `secret:portalai/<other>/*`.
- **`DenyOtherEnvRdsSecret`:** `secretsmanager:*` on `secret:rds!*`, where `aws:ResourceTag/aws:rds:primaryDBInstanceArn` is like `arn:*:rds:*:*:db:portalai-<other>`. RDS tags its managed secret with its database.
- **`DenyTrustChanges`:** `iam:UpdateAssumeRolePolicy` on `*`.
- **Boundaries:** each boundary's `rds!*` moves to its own `RdsSecret` statement, conditioned on its own database's tag.
- **ARNs:** the AWS-managed policy ARNs use `${AWS::Partition}`.

This scopes the RDS secret per environment for the boundaries and guards. The out-of-scope item below still applies to the task policies themselves (#1192).

**Size:** each policy is at most 6,144 characters, and each role ends up with at most 10 attached managed policies (dev 4, prod 5). The template is stack `github-oidc-deploy-roles`; its `Metadata.StackName` is unchanged.

### App templates

Each template names its environment's boundary itself, with no parameter and no workflow change:

- **`backend.yml`:** `TaskExecutionRole` and `TaskRole` set `PermissionsBoundary: !Sub "arn:${AWS::Partition}:iam::${AWS::AccountId}:policy/github-oidc-deploy-app-boundary-${Environment}"`. `Environment` allows only `dev` and `prod`.
- **`bastion.yml`:** `BastionRole`, the same.
- **`demo-toolpack.yml`:** `FunctionRole`, with `-dev` fixed. The stack is dev's, and its role is named `portalai-demo-toolpack-*`, under dev's boundary setter.

*Changed in slice 2b.* This section first had a parameter `AppBoundaryArn` that the workflows read from `github-oidc-deploy-roles`' outputs. The deploy roles can't read that stack: their `DescribeStacks` covers `stack/portalai-*` only, and #1165 keeps it out of every deploy grant (the simulator returned `implicitDeny`). Naming the boundary in the template needs no new grant, and a wrong ARN can't be passed in.

`packages/devops-cli` needs no change: `updateBackendParams` (`stacks.ts`) sends `UsePreviousValue` for every parameter it doesn't set, and the templates gain none.

### Docs

**`docs/AWS_CLI_OPS.md`, "Deploy roles (#1165)" section, gains a "Guard and boundaries (#1191)" part covering:**
- what each guard denies, in one line per statement;
- the boundary's purpose;
- the three rollout steps, with each step's Admin command;
- the simulator check list, `aws iam simulate-principal-policy` per deploy role, with:
  - expected `explicitDeny`: an operator role, a `portalai-deploy-*` policy, `portalai-iam`, the other environment's stack and role, attaching `AdministratorAccess`, and (after step 3) creating a role without the boundary;
  - expected `allowed`: the environment's own app stack, own task role with the boundary, and own task policy attach;
- revert: detach the guard policy.

**`docs/PROD_DEPLOY.runbook.md`:** after a release's deploy, check that each prod app role carries `github-oidc-deploy-app-boundary-prod` (`aws iam get-role`). The release that carries step 2 is the first where this applies.

## Migration / Seed

None. There's no database change.

## TDD test plan

All in `packages/devops-cli/src/__tests__/deploy-parity.test.ts` (`cd packages/devops-cli && npm run test:unit -- --testPathPattern deploy-parity`).

### Guard coverage (new `describe("deploy IAM guard (#1191)")`)

1. Both guards exist, named `github-oidc-deploy-guard-<env>`, each attached only to its own environment's deploy role, every statement `Deny`.
2. `DenyGoverningIam` names every governing pattern. The test derives the governing names from `iam.yml` and `iam-tagging.yml` (every `ManagedPolicyName` and `RoleName` that's an operator, admin or `portalai-deploy-*`) and checks each is matched by the guard's resources. A new operator or deploy policy is then caught automatically.
3. `DenyGoverningIam` and `DenyOtherEnvIam` cover every IAM write action in the deploy policies' `IamManageStackRoles` and `IamTagging` statements. These are derived from the templates, so a newly granted action is caught.
4. `DenyAccountStacks` covers every stack applied by Admin (`portalai-iam`, `portalai-iam-tagging`, `portalai-cost`), and every `STACK_WRITE` action the deploy policies grant.
5. Each guard denies the other environment's stack and IAM patterns. Neither denies its own, which is checked against the stack names the deploy workflows use (`portalai-<env>-backend` and the others).
6. The `DenyForeignAttach` allow-list equals exactly the policies the app templates attach. The test derives those from the templates' `ManagedPolicyArns`, so a new attachment fails until it's added to the allow-list.
7. After step 3, `DenyUnboundedRoleWrites` requires the environment's own boundary ARN.

### Boundaries

8. Each boundary is scoped to its environment: its S3, SSM and Secrets resources name `<env>` and never the other environment.
9. Every action granted by the app templates' own policies (`TaskManagedPolicy`, `TaskExecutionManagedPolicy`) appears in that environment's boundary. Otherwise the boundary would silently remove an app permission.

### App templates

10. Every `AWS::IAM::Role` in every `infra/cloudformation/*.yml` other than `iam*.yml` sets its environment's boundary ARN (dev's for `demo-toolpack.yml`). A new app role without it fails. The name it builds is the boundary's `ManagedPolicyName` in `iam-deploy-roles.yml`, and `Environment` allows only `dev` and `prod`.
11. Only `deploy-dev.yml` deploys `demo-toolpack.yml`, which names dev's boundary.

### Reach and size

12. No deploy-role grant (`iam.yml`, `iam-tagging.yml`) matches a guard, a boundary or their stack. This extends #1165's stack check to `policy/github-*`.
13. The `iam-deploy-roles.yml` policies stay within 6,144 characters. The #1160 limit test (:1656-1669) gains this file.
14. The #1165 test "defines exactly the two deploy roles" counts only `AWS::IAM::Role` resources. Its policies are covered by 1 and 8.

**Totals ≈ 18 cases** (several `it.each`).

## Acceptance criteria

- [ ] `simulate-principal-policy` returns `explicitDeny`, for each deploy role, for every check in the runbook's deny list, and `allowed` for its own-environment list.
- [ ] `deploy-dev` succeeds after step 1 and after step 3; prod's release after step 2 succeeds.
- [ ] Every app role has its environment's boundary (`aws iam get-role … PermissionsBoundary`).
- [ ] The app works with the boundaries in place, checked by an app-dev smoke: an upload, a secret-backed feature and the SSM bastion session.
- [ ] Termination protection is on for `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`, and a deploy role's `UpdateTerminationProtection` on them is `explicitDeny`.
- [ ] `deploy-parity.test.ts` fails when a governing name, deploy action, attachment or app role escapes the guard or boundary.

## Risks & rollback

- **A guard statement catches a legitimate deploy call.** The deploy fails with `AccessDenied` naming the action. Detection: the step-1 and step-3 `deploy-dev` runs, made before prod. Rollback: `aws iam detach-role-policy` of the guard (Admin), then fix the statement.
- **A boundary misses an app permission.** The app fails at runtime: an upload, a secret or SSM. Detection: the app-dev smoke after step 2, before the prod release. Rollback: redeploy the app stacks with the previous template, or widen the boundary.
- **Step 3 applied before step 2 has reached an environment.** The guard refuses that environment's role writes, so its deploy fails, closed. The runbook orders the steps, and the step-3 checklist starts with "every app role has the boundary" (`get-role`).
- **A managed-policy-per-role quota.** Dev reaches 4 attached and prod 5, under the default 10.

## Files touched

- **Edit:**
  - `infra/cloudformation/iam-deploy-roles.yml`: two boundaries, two guards, and the outputs;
  - `infra/cloudformation/backend.yml`, `bastion.yml`, `demo-toolpack.yml`: `PermissionsBoundary` on each role;
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`;
  - `docs/AWS_CLI_OPS.md`, `docs/PROD_DEPLOY.runbook.md`.
- **New:** `release-notes/unreleased/1191-deploy-iam-guard.md` (`kind: none`).

## Next step

`docs/DEPLOY_IAM_GUARD.plan.md` slices this along the rollout:
1. The boundaries and the guard (statements 1-5), with tests 1-6, 8-9 and 12-14. Admin applies, the simulator verifies, then a `deploy-dev` run.
2. The app templates and workflows pass and set the boundary, with tests 10-11. `deploy-dev` and the app-dev smoke follow; prod at its next release.
3. The guard's statements 6-7 and test 7. Admin applies, the simulator verifies, then a `deploy-dev` run and termination protection on the account stacks.

Each slice is a commit on `fix/1191-deploy-iam-guard`, and each Admin apply happens on your go-ahead.
