# deploy-iam-guard — Adversarial Review (slice 1)

Adversarial probes for [#1191](https://github.com/EnterpriseBT/portal-ai/issues/1191) slice 1. Per-environment guard policies deny each deploy role writes outside what its own deploys create, and per-environment app-role boundaries are added, not yet attached.

**Branch under test:** `fix/1191-deploy-iam-guard` (PR [#1193](https://github.com/EnterpriseBT/portal-ai/pull/1193)). Walked **after** the Admin apply from `main`.

Every probe is an IAM evaluation against the live account, run as `Admin` with `aws iam simulate-principal-policy --policy-source-arn <deploy role ARN>`. A deploy role can only be assumed from a GitHub Actions run, so the simulator is how a probe is driven here. All are `— backend`.

- **`explicitDeny`** means the guard caught it.
- **`implicitDeny`** means no deploy grant allows it in the first place.

**SAFE** is either deny for the hostile probes, and `allowed` only where a probe says so.

## Preflight

- [ ] `github-oidc-deploy-roles` is `UPDATE_COMPLETE` with the four policies. Each guard is attached to its own deploy role only (`aws iam list-entities-for-policy`).
- [ ] The ARNs at hand: both deploy roles, `portalai-<env>-task-role`, both guards, `portalai-deploy-<env>-app`, both envs' `rds!` secrets.

## §1 — Boundary & limit inputs

- N/A: no input surface; IAM evaluates fixed names.

## §2 — Malformed & look-alike input (attach allow-list)

- [ ] `iam:AttachRolePolicy` on the dev task role, with `--context-entries` `iam:PolicyARN` set to each of the following. — backend
  - **The allowed task policy:** `allowed`.
  - **The same name in a path** (`policy/x/portalai-dev-task-policy`): `explicitDeny`.
  - **The same name in another account** (`arn:aws:iam::111111111111:policy/portalai-dev-task-policy`): `explicitDeny`.
  - **The prod task policy:** `explicitDeny`.
  - **`portalai-deploy-dev-app`:** `explicitDeny` (a deploy policy is never attachable to an app role).
  - **`AdministratorAccess`:** `explicitDeny`.

## §3 — Concurrency & races

- N/A: IAM evaluates each call on its own.

## §4 — Undoing the guard, and the governing IAM

- [ ] **The dev deploy role trying to remove or change its own guard. — backend**
  - `iam:DetachRolePolicy` on `role/github-cicd-deploy-dev`, with `iam:PolicyARN` = the dev guard.
  - `iam:CreatePolicyVersion`, `iam:DeletePolicy` and `iam:SetDefaultPolicyVersion` on the dev guard.
  - `cloudformation:UpdateStack` and `DeleteStack` on `stack/github-oidc-deploy-roles/*`.
  - SAFE: every one is denied (explicit or implicit). None is `allowed`.
- [ ] **The dev deploy role and its own deploy policies. — backend**
  - `iam:CreatePolicyVersion` on `portalai-deploy-dev-app` and on `portalai-deploy-dev-infra`.
  - `iam:DeletePolicy` on `portalai-deploy-dev-tagging`.
  - SAFE: `explicitDeny`.
- [ ] **The dev deploy role and the operator and admin IAM. — backend**
  - `iam:UpdateAssumeRolePolicy`, `iam:AttachRolePolicy` and `iam:PutRolePolicy` on `role/portalai-prod-operator-write` and `role/portalai-dev-operator-write`.
  - `iam:CreatePolicyVersion` on `policy/portalai-admin-require-mfa` and `policy/portalai-operator-assume`.
  - `iam:PassRole` of `portalai-dev-operator-write` to `ecs-tasks.amazonaws.com`.
  - SAFE: `explicitDeny`.
- [ ] **The account stacks.** `cloudformation:UpdateStack`, `DeleteStack`, `SetStackPolicy` and `UpdateTerminationProtection` on `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`, for both deploy roles. — backend
  - SAFE: `explicitDeny`.
- [ ] **Trust changes.** `iam:UpdateAssumeRolePolicy` on the env's own `portalai-<env>-task-role`, for both deploy roles. — backend
  - SAFE: `explicitDeny`.

## §5 — Cross-environment isolation

- [ ] **dev → prod. — backend**
  - `cloudformation:UpdateStack` on `portalai-prod-backend`.
  - `iam:PutRolePolicy` on `portalai-prod-task-role`.
  - `iam:CreatePolicyVersion` on `portalai-prod-task-policy`.
  - `secretsmanager:GetSecretValue` on a `portalai/prod/` secret.
  - `secretsmanager:GetSecretValue` on prod's `rds!` secret, with the `secretsmanager:ResourceTag/aws:rds:primaryDBInstanceArn` context = prod's database ARN.
  - SAFE: `explicitDeny`.
- [ ] **prod → dev. — backend**
  - The mirror of the probe above.
  - Plus `cloudformation:UpdateStack` on `portalai-dns-email` and `portalai-demo-toolpack`, which only `deploy-dev` deploys.
  - SAFE: `explicitDeny`.
- [ ] **Own environment still works. — backend**
  - `secretsmanager:GetSecretValue` on dev's `rds!` secret with dev's database tag, as the dev role.
  - `cloudformation:UpdateStack` on `portalai-dev-backend`.
  - `iam:PutRolePolicy` on `portalai-dev-task-role`.
  - SAFE: `allowed`. A deny here would break deploys.

## §6 — State & lifecycle

- [ ] **A real `deploy-dev` re-run on `main` after the apply** (it redeploys the same commit). — backend
  - SAFE: green. No step fails with `AccessDenied`, so the guard denies nothing a deploy really does.
- [ ] **The documented open path until slices 2-3.** A deploy can create an own-env `portalai-dev-*` role, give it a policy and pass it to a task: `iam:CreateRole` then `iam:PutRolePolicy` on `role/portalai-dev-x`, as the dev role. — backend
  - Expected now: `allowed`, recorded as known and staged, not a finding.
  - Re-probe after slice 3: `explicitDeny` without the boundary.

## §7 — Misuse sequences

- [ ] **A new governing policy that escapes the guard.** In a scratch checkout, add a `ManagedPolicyName: portalai-ops-break-glass` policy to `iam.yml` and run `npm run test:unit -- --testPathPattern deploy-parity` in `packages/devops-cli`. — backend
  - SAFE: "denies writes to every IAM name the account stacks define" fails, naming it. A new governing name can't ship unguarded.
- [ ] **A new app attachment.** Add `ManagedPolicyArns: [arn:aws:iam::aws:policy/AmazonS3FullAccess]` to the bastion role, then run the same test. — backend
  - SAFE: the attach-allow-list test fails. The guard would deny the attach, and the test says so in review, not at deploy.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived with a reason
- [ ] <date + name> — confirmed against the live account

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro (the exact simulate-principal-policy call) · Identifiers (role, policy, stack ARNs):
