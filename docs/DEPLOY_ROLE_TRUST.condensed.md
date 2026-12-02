# Pin the deploy roles' OIDC trust in code — Condensed design (#1165)

**Issue:** [EnterpriseBT/portal-ai#1165](https://github.com/EnterpriseBT/portal-ai/issues/1165) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.**
- `github-cicd-deploy-dev` trusted any branch starting with `main` (`StringLike …:refs/heads/main*`). Any repo writer could run a workflow as a role that manages `portalai-*` IAM in the account prod shares.
- The live trust was fixed on 2026-12-02 (`StringEquals …:refs/heads/main`), but both deploy roles were created in the console. `iam.yml` attaches policies to them by name and doesn't own their trust, which is how the wildcard drifted in unreviewed.
- This change puts both roles' trust in reviewed CloudFormation, with a test that pins the rule. It touches `infra/cloudformation`, `packages/devops-cli` (test only) and `docs`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Deploy roles | console-created | `github-cicd-deploy-dev` / `-prod`; the trust lives only in IAM |
| Policies attached by name | `infra/cloudformation/iam.yml:499, 632, 832, 969` | `Roles: [github-cicd-deploy-{dev,prod}]` |
| `portalai-iam` stack | `infra/cloudformation/iam.yml:1-13` | Admin-applied, at 50,722 of 51,200 bytes, so a new resource doesn't fit |
| Companion stack pattern | `infra/cloudformation/iam-tagging.yml:1-7` | `portalai-iam-tagging`, created to escape that limit (#1160) |
| Template tests | `packages/devops-cli/src/__tests__/deploy-parity.test.ts:100` | `loadIam(file)` parses any `infra/cloudformation` template |
| Trust in use | `.github/workflows/deploy-dev.yml:77`, `deploy-prod.yml:107,118` | Dev assumes from `main`; prod runs in the `prod` environment |
| Documented prod trust | `docs/PROD_DEPLOY.runbook.md:30` | `sub` = `repo:EnterpriseBT/portal-ai:environment:prod` |

## Decision — import the two roles into a new `portalai-iam-deploy-roles` stack

**Options considered:**
- **(a) Import both roles into CloudFormation.** The trust becomes reviewed code, and CloudFormation drift detection reports any console edit.
- **(b) Keep the console roles; commit a copy of each trust policy, with a `portalops` check comparing live to committed.** This only detects drift, and only when someone runs the check.
- **(c) A test on a committed copy only.** It never sees the live role.

**Chosen: (a), in a new companion stack** `infra/cloudformation/iam-deploy-roles.yml`, applied as `portalai-iam-deploy-roles` by `Admin`, like `portalai-iam-tagging`. It's separate because `iam.yml` has no room and because importing a role should have a small blast radius.

**Each role is an `AWS::IAM::Role`:**
- `RoleName` set to the existing name.
- `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`. Removing the stack must never delete a deploy role, and import requires `DeletionPolicy` anyway.
- `AssumeRolePolicyDocument`: federated `!Sub arn:aws:iam::${AWS::AccountId}:oidc-provider/token.actions.githubusercontent.com`, `sts:AssumeRoleWithWebIdentity`, `StringEquals` on `aud` = `sts.amazonaws.com` and `sub`:
  - **dev:** exactly `repo:EnterpriseBT/portal-ai:ref:refs/heads/main`;
  - **prod:** exactly `repo:EnterpriseBT/portal-ai:environment:prod`.
- **No `ManagedPolicyArns` and no `Policies`.** Permissions stay where they are: `iam.yml`'s by-name attachments, plus any console attachment still in place. Leaving the properties out keeps CloudFormation from owning, and so from detaching, the role's existing policies.
- **Everything else is copied from the live roles:** `Path`, `MaxSessionDuration` and `Description` as `aws iam get-role` shows them, so the import changes nothing.

**Applying it** is one `aws cloudformation create-change-set --change-set-type IMPORT --resources-to-import …` by `Admin`, reviewed, then executed. It's documented as a runbook step in `docs/AWS_CLI_OPS.md`. It's an account change, done only on your go-ahead.

**The guard** is a test in `deploy-parity.test.ts`:
- Each deploy role's trust has exactly one statement.
- It uses `StringEquals` on `sub` and `aud`, with the exact values above and no `StringLike` or `*` anywhere in the document.
- `DeletionPolicy` is `Retain`.
- Neither role declares `ManagedPolicyArns` or `Policies`.
- The `sub` values match what the workflows assume from: `deploy-dev.yml` and `deploy-site-dev.yml` don't run on other branches, and `deploy-prod.yml`'s jobs use `environment: prod`.

## Plan — 1 slice

**Files**
- New: `infra/cloudformation/iam-deploy-roles.yml`, the two roles as above.
- Edit: `packages/devops-cli/src/__tests__/deploy-parity.test.ts`, a `describe("deploy-role trust is pinned (#1165)")` block. It fails on today's wildcard by testing the rule against the old `StringLike …main*` document as well as against the template.
- Edit: `docs/AWS_CLI_OPS.md`, a "Deploy roles (#1165)" paragraph beside the operator roles: the trust rule, the stack, the import command, and "change the trust only through this stack".
- Edit: `docs/PROD_DEPLOY.runbook.md:30`, pointing the prod trust at the stack.
- New: `release-notes/unreleased/1165-deploy-role-trust.md`, `kind: none` (no shipped source changes, so `lint:release-notes` doesn't require one; added for the record).

**Tests:** `cd packages/devops-cli && npm run test:unit -- --testPathPattern deploy-parity`, then `npm run lint`, `npm run type-check` and `npm run format:check`.

## Smoke (manual, against the AWS account; all backend)

1. Before the import, as `Admin`: `aws iam get-role --role-name github-cicd-deploy-{dev,prod}`. The `AssumeRolePolicyDocument` matches the template (dev exactly `…:ref:refs/heads/main`, prod `…:environment:prod`). Note `Path`, `MaxSessionDuration` and the attached policies.
2. Create the `IMPORT` change set. Its `Changes` show only `Import` for the two roles: no `Modify`, no `Remove`.
3. Execute it. The stack is `IMPORT_COMPLETE`.
4. `aws cloudformation detect-stack-drift`, then `describe-stack-resource-drifts`: both roles `IN_SYNC`.
5. `aws iam list-attached-role-policies` on both roles: the same list as step 1, with nothing detached.
6. Push a no-op to `main` (or re-run `deploy-dev`): `configure-aws-credentials` assumes the dev role and the run gets past the AWS steps.
7. Optional: dispatch `deploy-dev` from a branch named `main-1165-probe`. It's refused at `sts:AssumeRoleWithWebIdentity`.

## Out of scope

- **The GitHub OIDC provider itself:** console-created and shared. Importing it is a separate change with a larger blast radius.
- **Moving the roles' permission policies out of `iam.yml`:** no change to what the roles can do.
- **Detaching any remaining `AdministratorAccess`:** #397's rollout owns that.
