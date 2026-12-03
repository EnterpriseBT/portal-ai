# Deploy IAM guard — Plan

**This plan implements the deploy-role guard and the app-role boundaries in three TDD slices that follow the rollout order. Each slice ends in an Admin apply or a deploy that the policy simulator verifies, because the template alone proves nothing until it's applied.**

Spec: `docs/DEPLOY_IAM_GUARD.spec.md`. Discovery: `docs/DEPLOY_IAM_GUARD.discovery.md`. Issue: #1191. It builds on #1165 (the `github-oidc-deploy-roles` stack, outside every deploy grant).

There are 3 slices, each behind a green test suite and each leaving the repo compilable. **Each slice is its own PR, and nothing is applied until its PR is merged:** Admin applies `github-oidc-deploy-roles` from `main`, so the live stack always matches a reviewed commit there.
- **Slice 1** is this branch's PR.
- **Slice 2** (`fix/1191-app-role-boundary`) opens after slice 1 is applied, since its workflows read the stack's boundary outputs.
- **Slice 3** (`fix/1191-require-app-boundary`) opens only after a prod release has carried slice 2. It makes the guard require the boundary on every role write, so applied before prod's app roles carry the boundary, it would fail the next prod deploy.
- **The PR bodies:** slices 1 and 2 say `Refs #1191`; slice 3's closes it.

Run tests from the package (never invoke jest directly):

```bash
cd packages/devops-cli && npm run test:unit -- --testPathPattern deploy-parity
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run them in a focused run.
4. Run `npm run lint && npm run type-check && npm run format:check` at the boundary.
5. Commit.
6. Apply, deploy and verify, as the slice says.

**Sequencing rationale:**
- **Slice 1** first: the boundaries and the guard (statements 1-5) change no app template and block no legitimate deploy call, so they can be applied at once.
  - The boundary ARNs it outputs are what slice 2's workflows read.
  - Admin applies it **from `main`, after its PR merges**, so the outputs exist before slice 2's PR opens.
- **Slice 2** next: the app templates and workflows set the boundary. It goes out with the merge's `deploy-dev`, then with prod's next release.
- **Slice 3** last: the guard requires the boundary. It's safe only once every app role in both environments carries one.

---

## Slice 1 — Boundaries and the guard (statements 1-5)

Two per-environment boundaries and two per-environment guards in `iam-deploy-roles.yml`, with the stack outputs `AppBoundaryDevArn` and `AppBoundaryProdArn`.

**Files**

- **Edit `infra/cloudformation/iam-deploy-roles.yml`:**
  - `AppBoundaryDev` and `AppBoundaryProd`. The three AWS-managed policies' actions are copied from their default versions with `aws iam get-policy-version`, read-only, with the version ids in comments.
  - `GuardDev` and `GuardProd`, with statements 1-5.
  - The `Outputs`.
- **Edit `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:**
  - a new `describe("deploy IAM guard (#1191)")`;
  - #1165's "exactly the two deploy roles" test counts `AWS::IAM::Role` only (spec 14);
  - #1165's stack-reach test extends to `policy/github-*` (spec 12);
  - the #1160 policy-size test includes this file (spec 13).
- **New `release-notes/unreleased/1191-deploy-iam-guard.md`** (`kind: none`). Nothing under the shipped-source paths changes, so it isn't required; it's added for the record.

**Steps**

1. **Tests:** spec cases 1-6, 8, 9, 12, 13 and 14. The governing names, deploy actions, account stacks, environment patterns and attachments are each derived from the templates rather than hard-coded, so the tests keep catching what's added later. Run them and confirm they fail.
2. **Implement** the four policies and the outputs. Size each against 6,144 characters, then run the tests to green.
3. Lint, type-check, format. Run `aws cloudformation validate-template` (read-only).
4. **Merge the PR, then apply from `main`, as Admin, on your go-ahead:** `aws cloudformation deploy --stack-name github-oidc-deploy-roles --template-file infra/cloudformation/iam-deploy-roles.yml --capabilities CAPABILITY_NAMED_IAM`. Review its change set first: four `Add`s and no changes to the roles.
5. **Verify:**
   - `simulate-principal-policy` for both deploy roles, using the runbook's deny list (everything except the boundary checks, which belong to slice 3) and its allowed list;
   - re-run the latest `deploy-dev` on `main` (it deploys the same commit). It must pass with the guard attached.

**Done when:**
- The listed cases pass.
- The stack has its outputs.
- Every simulator deny check returns `explicitDeny` and every allow check `allowed`.
- `deploy-dev` is green under the guard.

**Risk:**
- **A guard statement catches a call a deploy really makes.** The re-run `deploy-dev` shows it as `AccessDenied`. Revert with `aws iam detach-role-policy` on the guard, fix it, re-apply.
- **The derived-name tests may surface a name the spec missed.** Treat that as a spec correction, not a test tweak.

---

## Slice 2a — Deploy roles may set their own boundary (found while starting slice 2)

CloudFormation puts a boundary on an existing role with `iam:PutRolePermissionsBoundary`. No deploy grant allowed it: the simulator returned `implicitDeny` for both roles, so slice 2's first deploy would have failed.

`github-oidc-deploy-boundary-setter-<env>` allows the deploy role two actions, on its own environment's roles (and `portalai-demo-toolpack-*` for dev), only with its own environment's boundary (`iam:PermissionsBoundary`):
- `PutRolePermissionsBoundary`;
- `DeleteRolePermissionsBoundary`, so a failed update that set the boundary can roll back instead of stranding the stack in `UPDATE_ROLLBACK_FAILED` (code review).

The guards change in two ways:
- **Boundary changes:** both add `PutRolePermissionsBoundary` and `DeleteRolePermissionsBoundary` to their governing-IAM and other-environment denies, so the operator roles and the other environment stay out of reach.
- **Creating a role:** a new `DenyUnboundedCreate` refuses `iam:CreateRole` unless the role carries the environment's boundary, so deleting and recreating a role can't shed it (code review). This moves slice 3's `CreateRole` part forward. It's safe now: the app roles already exist, and from 2b on every template creates its roles with the boundary.

- **Its own PR,** merged and applied from `main` **before** 2b merges. 2b's merge triggers `deploy-dev` at once, and that run needs the permission.
- **Verify with the simulator:**
  - setting (and removing) the env's own boundary on its task role → `allowed`;
  - a different boundary → `implicitDeny` (the setter's condition doesn't match, and no statement denies it);
  - the other environment's role, or an operator role → `explicitDeny`;
  - `CreateRole` without the env's boundary → `explicitDeny`, and with it → `allowed`.
- **Verify the live quota:** `aws iam list-attached-role-policies` shows each deploy role under ten managed policies (dev 5, prod 6 after this apply). The parity test sees only the policies the templates attach.

## Slice 2 — App roles carry the boundary (second PR)

`backend.yml`, `bastion.yml` and `demo-toolpack.yml` take `AppBoundaryArn` and set it on every role. The deploy workflows read the ARN from slice 1's outputs and pass it.

**Files**

- **Edit `infra/cloudformation/backend.yml`, `bastion.yml`, `demo-toolpack.yml`:** the `AppBoundaryArn` parameter, and `PermissionsBoundary` on each role.
- **Edit `.github/workflows/deploy-dev.yml`:**
  - a step reading `AppBoundaryDevArn` from `github-oidc-deploy-roles`;
  - pass it to the `portalai-dev-backend`, `portalai-dev-bastion` and `portalai-demo-toolpack` deploys.
- **Edit `.github/workflows/deploy-prod.yml`:** the same with `AppBoundaryProdArn`, for `portalai-prod-backend` and `portalai-prod-bastion`.
- **Edit `packages/devops-cli/src`:** any path that deploys or updates these stacks passes or keeps the parameter, for example `UsePreviousValue` on an update.
- **Edit `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:** spec cases 10 and 11.
- **Edit `docs/PROD_DEPLOY.runbook.md`:** the release carrying this slice notes the new parameter and the post-deploy `get-role` check.

**Steps**

1. **Tests:** spec 10 (every app-template role sets `PermissionsBoundary: !Ref AppBoundaryArn`) and 11 (every deploy of those stacks passes it). Run them and confirm they fail.
2. **Implement** the template and workflow changes, then run the tests to green.
3. Lint, type-check, format. `validate-template` on the three app templates.
4. **Merge the PR.** Slice 1 is already applied, so its outputs exist. The merge's `deploy-dev` adds the boundary to dev's roles.
5. **Verify dev:**
   - `aws iam get-role` on each dev app role shows `AppBoundaryDev` as its boundary;
   - an app-dev smoke: upload a file, use a secret-backed feature, open an SSM bastion session.
6. **Prod's next release** carries it. Afterwards, the same `get-role` checks against `AppBoundaryProd`.

**Done when:**
- Spec 10-11 pass.
- Every app role in both environments shows its environment's boundary.
- The app-dev smoke passes.

**Risk:**
- **A boundary missing a permission the app uses** shows up in the app-dev smoke, before prod. The fix is to widen the boundary in slice 1's stack and re-apply.
- **Adding a boundary to an existing role** is an in-place update (`PutRolePermissionsBoundary`), not a replacement. Confirm with the backend change set's `Replacement` column in the dev run.

---

## Slice 3 — The guard requires the boundary (third PR)

`DenyUnboundedRoleWrites` and `DenyBoundaryRemoval` are added to both guards. `CreateRole` is already covered by slice 2a's `DenyUnboundedCreate`. `DenyBoundaryRemoval` overrides 2a's permission to remove a boundary, which is only needed until every role carries one. Then termination protection goes on the account stacks.

**Starts only after** prod's release has carried slice 2 and every prod app role shows the boundary.

**Files**

- **Edit `infra/cloudformation/iam-deploy-roles.yml`:** statements 6 and 7 in `GuardDev` and `GuardProd`.
- **Edit `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:** spec case 7, and the size check (spec 13) still holding.
- **Edit `docs/AWS_CLI_OPS.md`:** the "Guard and boundaries (#1191)" section's step 3 and the full simulator list. This is written in slice 1 with steps 1-2 and finished here.

**Steps**

1. **Tests:** spec 7. Run it and confirm it fails.
2. **Implement** statements 6 and 7, then run the tests to green.
3. Lint, type-check, format, `validate-template`.
4. **Pre-check:** every app role in both environments has its boundary (`get-role`).
5. **Apply, as Admin, on your go-ahead:** re-deploy `github-oidc-deploy-roles`.
6. **Verify:**
   - the simulator's boundary checks: creating a role without the boundary → `explicitDeny`; with it → `allowed`; deleting a boundary → `explicitDeny`;
   - a `deploy-dev` run passes.
7. **Termination protection** on `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`, as Admin. A simulator check that a deploy role's `UpdateTerminationProtection` on them is `explicitDeny`.

**Done when:** spec 7 passes, the boundary simulator checks hold, `deploy-dev` is green, and the three account stacks are protected.

**Risk:**
- **Applying before prod carries slice 2** fails prod's next deploy, closed. The pre-check in step 4 prevents it.

---

## Sequence summary

| Slice | Lands | Applied by | Gate |
|---|---|---|---|
| 1 | Boundaries, guard statements 1-5, outputs, tests | Admin, from `main` after its PR merges | Simulator deny and allow lists; `deploy-dev` re-run green |
| 2 (second PR) | Boundary on every app role; workflows pass it | The merge's `deploy-dev`, then prod's release | `get-role` shows the boundary; app-dev smoke |
| 3 (third PR) | Guard requires the boundary; termination protection | Admin, after prod has slice 2 | Boundary simulator checks; `deploy-dev` green |

## Cross-slice notes

- **Public wording.** Every commit, doc and PR body states what is denied and why. Nothing narrates how the earlier grants could be misused (#1191 is public).
- **Docs move with the slices.** `AWS_CLI_OPS.md`'s guard section is written in slice 1 (steps 1-2, simulator list) and finished in slice 3. `PROD_DEPLOY.runbook.md` is updated in slice 2.
- **Derived tests are the long-term guard.** A new operator policy, deploy action, attachment or app role is caught by spec cases 2, 3, 6 and 10 without editing the test.
- **The review chain runs per PR:**
  - each PR runs code review, security review (required, since it's IAM), smoke (its slice's verification) and adversarial (full ticket);
  - **Live state follows `main`:** a slice is applied only from `main`, after its PR merges.
- **`rds!*`:** both boundaries keep the shared RDS secret pattern. Scoping it per environment is the spec's named follow-up; file it as a ticket during slice 1.

## Next step

Implementation begins on `fix/1191-deploy-iam-guard` with slice 1, tests first, once discovery, spec and plan are confirmed. Each Admin apply waits for your go-ahead.
