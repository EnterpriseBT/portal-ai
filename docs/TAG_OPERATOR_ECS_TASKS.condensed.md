# Tag the operator CLIs' one-off ECS tasks — Condensed design (#1167)

**Issue:** [EnterpriseBT/portal-ai#1167](https://github.com/EnterpriseBT/portal-ai/issues/1167) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** #1160 tags every PortalsAI stack, service task, deploy one-off and secret with `Project=portalai` and `Env=dev|prod`, so Cost Explorer splits spend by environment. The one-off ECS tasks the operator CLIs start through `runApiTask` still run untagged, so their Fargate time lands in the untagged bucket. Those tasks are `portalai org delete` and `demo delete`, and `portalops db seed`, `db upgrade` and `jobs redispatch`. This change tags them at launch and lets the operator write roles do that. Packages: `packages/cli-env`, `infra/cloudformation`, plus `packages/devops-cli`'s parity test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The one-off launcher | `packages/cli-env/src/ecs-task.ts:156` (`RunTaskCommand` in `runApiTask`) | No `tags`. Callers: `packages/admin-cli/src/commands/org-deletion.ts:53`, `packages/devops-cli/src/ecs.ts:26,36,49` |
| Env → tag value | `packages/cli-env/src/aws.ts:175` (`costEnvTag`) | `"prod"` for a production env, else `"dev"`; already used to tag new secrets (`aws.ts:213`) |
| Operator write grants | `infra/cloudformation/iam.yml:347` (`EcsRunOneOffTasks`, dev; prod at `:390`) | `ecs:RunTask` on `task/portalai-<env>/*` and the API task definition, but no `ecs:TagResource`. ECS refuses a `RunTask` with tags without it |
| Operator write roles | `iam.yml:432` (`DevOperatorWriteRole`; prod at `:463`) | They list their policies in `ManagedPolicyArns` |
| Tagging companion stack | `infra/cloudformation/iam-tagging.yml` (`portalai-iam-tagging`) | Exists because `iam.yml` is at 50,699 of CloudFormation's 51,200 inline bytes |
| Tests | `packages/cli-env/src/__tests__/ecs-task.test.ts:99`; `packages/devops-cli/src/__tests__/deploy-parity.test.ts:1548` (tagging policies) | |

## Decision — where the tag grant lives, and how it attaches

- **A. Add `ecs:TagResource` to `EcsRunOneOffTasks` in `iam.yml`.** About 60 bytes. The statement's resources include the task definition, so the role could also tag task definitions and running service tasks.
- **B. A policy in `iam-tagging.yml` that attaches itself by role name (`Roles:`)**, as the issue proposed and as #1160 did for the deploy roles. But the operator write roles declare `ManagedPolicyArns` in `iam.yml`. #1165 recorded (in `iam-deploy-roles.yml`'s header) that a role declaring that list owns its attachments, so a later `portalai-iam` apply could detach a policy attached from elsewhere.
- **C. A policy in `iam-tagging.yml`, listed in the role's `ManagedPolicyArns` in `iam.yml`.** That is about 190 bytes in `iam.yml`.

**Decision: C.** `portalai-<env>-operator-tagging` (one per env, in `iam-tagging.yml`) allows `ecs:TagResource` on `task/portalai-<env>/*` only when `ecs:CreateAction` is `RunTask`. Only tagging a task as it launches passes; retagging a running task or tagging anything else doesn't. Each write role lists it in `iam.yml` through an `!ImportValue` of `iam-tagging.yml`'s `portalai-<env>-operator-tagging-arn` export, so `portalai-iam` owns the attachment, no apply detaches it, and CloudFormation enforces the apply order and refuses to delete a policy still in use (code review). The name falls under the deploy guard's `portalai-*-operator-*` deny (#1191), so no deploy role can change it.

**Apply order:** Admin applies `portalai-iam-tagging` first, which creates the policies and exports, then `portalai-iam`, which imports and attaches them. Until both are applied, a role may launch but not tag: `runApiTask` then retries the launch untagged and warns on stderr, naming the policy (code review), so no one-off is blocked. Any other refusal is `EnvNotAuthorizedError` (exit 4), and a launch ECS reports as failed is `EnvInfraError` (exit 7) with ECS's reason. The `Env` tag follows the env's AWS name, so an override env pointed at prod tags `Env=prod`.

## Plan — one slice

**Files**
- Edit: `packages/cli-env/src/ecs-task.ts`: `RunTaskCommand` gets `tags: [{ key: "Project", value: "portalai" }, { key: "Env", value: costEnvTag(def) }]`.
- Edit: `infra/cloudformation/iam-tagging.yml`: `DevOperatorTaggingPolicy` and `ProdOperatorTaggingPolicy` (no `Roles:`), and the header names the operator roles too.
- Edit: `infra/cloudformation/iam.yml`: each write role's `ManagedPolicyArns` gains its env's tagging policy ARN.
- Edit: `docs/AWS_CLI_OPS.md`: the operator-roles table (`operator-write` row) and "Cost alerting and allocation" name the tag grant and the apply order.
- New: `release-notes/unreleased/1167-tag-operator-ecs-tasks.md` (`kind: none`). This isn't shipped source, so it's only needed if the lint asks.

**Tests** (`cd packages/cli-env && npm run test:unit`, `cd packages/devops-cli && npm run test:unit`)
- `ecs-task.test.ts`: `RunTaskCommand` carries `Project=portalai` and `Env=dev` for app-dev, and `Env=prod` for a production env.
- `deploy-parity.test.ts`:
  - each operator tagging policy allows only `ecs:TagResource`, on its own env's `task/portalai-<env>/*`, with `ecs:CreateAction: RunTask`;
  - each operator write role lists its own env's tagging policy, and not the other env's;
  - the existing `iam.yml` size test still passes.

## Smoke (manual, against app-dev, after the merge and both applies)

1. Admin applies `portalai-iam-tagging`, then `portalai-iam` (change sets first). The tagging change set adds two policies. The `iam` change set modifies only the two write roles, with no replacement.
2. Simulator, as `portalai-dev-operator-write`:
   - `ecs:TagResource` on `task/portalai-dev/x` with `ecs:CreateAction=RunTask` → `allowed`;
   - without the `ecs:CreateAction` context → `implicitDeny`;
   - on `task/portalai-prod/x` → `implicitDeny`;
   - on `service/portalai-dev/portalai-api-dev` → `implicitDeny`.
   - Mirror for `portalai-prod-operator-write`.
3. With the dev operator write role and a rebuilt CLI, run `npx portalops jobs redispatch --env app-dev --dry-run --yes --json`. It's non-destructive, and it exits 0.
4. `aws ecs describe-tasks --cluster portalai-dev --tasks <taskArn> --include TAGS --query "tasks[0].tags"` → `Project=portalai`, `Env=dev`.
5. Prod is covered by step 2's mirror. The first prod one-off after this change confirms it live (`describe-tasks` as in step 4).

## Out of scope

- Everything #1160 already tags, and the deploy workflows' one-offs (tagged since #1160).
- Activating the cost-allocation tags in Billing (#1160's leftover, an account action).
- The deploy roles' trust (#1165).
