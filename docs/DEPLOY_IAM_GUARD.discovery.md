# Deploy IAM guard — Discovery

**Issue:** [EnterpriseBT/portal-ai#1191](https://github.com/EnterpriseBT/portal-ai/issues/1191)

**Why this exists.** The GitHub OIDC deploy roles (`github-cicd-deploy-{dev,prod}`) can manage IAM and CloudFormation by the name prefix `portalai-*`. That prefix was sized for the app stacks, but it also covers:
- the account-global IAM stacks;
- the managed policies that grant the deploy roles their own permissions;
- the operator identities and the admin MFA policy;
- for the dev role, prod's app IAM.

The policy simulator (read-only, 2026-12-02) confirmed the live roles hold these grants. A deploy job runs third-party build dependencies, so whatever runs there must not be able to change the IAM that governs the deploy and operator identities, or reach the other environment.

This is the guard that keeps each deploy role inside what its own deploys create, enforced where the deploy roles can't remove it. This doc names what is denied and why. It deliberately does not walk through how the current grants could be misused.

## The current shape

### What the deploys create (the legitimate scope)

| Stack (deployed by) | IAM it creates | Managed policies it attaches |
|---|---|---|
| `portalai-<env>-backend` (`backend.yml`) | `portalai-<env>-task-execution-policy` :317, `-task-execution-role` :349, `-task-policy` :366, `-task-role` :411 | `service-role/AmazonECSTaskExecutionRolePolicy` :358, and its own two |
| `portalai-<env>-bastion` (`bastion.yml`) | an auto-named role :18 and instance profile :35 (`portalai-<env>-bastion-…`) | `AmazonSSMManagedInstanceCore` :29 |
| `portalai-demo-toolpack` (`demo-toolpack.yml`, dev only) | an auto-named role :41 | `service-role/AWSLambdaBasicExecutionRole` :52 |
| network, database, cache, frontend, site, dns-certs, dns-email | none | none |

**Stacks each deploy writes:**
- `deploy-dev.yml`: `portalai-dev-{network,dns-certs,database,bastion,cache,frontend,site,backend}`, plus `portalai-dns-email` :128 and `portalai-demo-toolpack` :152.
- `deploy-prod.yml`: `portalai-prod-{network,database,bastion,cache,frontend,backend}`. It only reads `portalai-dev-dns-certs` :43.
- `deploy-static-site.yml`: `portalai-<env>-site` :153.
- **Never by CI:** `portalai-iam`, `portalai-iam-tagging`, `portalai-cost`, `github-oidc-deploy-roles`.

### The grants (identical for dev and prod)

| Statement | Location | Scope |
|---|---|---|
| `CloudFormationStacks`: create/update/delete stacks and change sets, stack policy, termination protection | `iam.yml:645-666` (dev), `:982-1003` (prod) | `stack/portalai-*/*` |
| `IamManageStackRoles`: role, policy, policy-version and instance-profile writes, trust updates, attach/put/detach | `iam.yml:675-701`, `:1012-1038` | `role/`, `policy/`, `instance-profile/portalai-*`, with no condition |
| `IamPassRole` | `iam.yml:715-725`, `:1052-1062` | `role/portalai-*`, passed to ecs-tasks, ec2 or lambda |
| `IamTagging` | `iam-tagging.yml:135-144`, `:286-295` | the same three `portalai-*` patterns |

### The governing IAM the prefix also covers

All in `iam.yml` (stack `portalai-iam`) unless noted:
- the user `portalai-operator` :29;
- `portalai-operator-assume` :37;
- `portalai-admin-require-mfa` :74;
- `portalai-{dev,prod}-operator-{read,write}` policies :102, :213, :325, :368 and roles :418, :433, :449, :464;
- the deploy policies `portalai-deploy-{dev,prod}-{app,infra}` :496, :629, :829, :966;
- `portalai-deploy-{dev,prod}-tagging` and `portalai-deploy-prod-snapshot-prune` (`iam-tagging.yml` :25, :176, :302).

### Where a guard can live

- **`iam-deploy-roles.yml`**, the stack `github-oidc-deploy-roles` from #1165, is outside `portalai-*`, so no deploy role can write it. A managed policy there attaches by `Roles:` list (as `iam.yml` does), never through the roles' `ManagedPolicyArns` (comment :12-15).
- **`iam.yml` is at 50,721 of 51,200 bytes**, so the guard can't go there.
- **Tests:** `deploy-parity.test.ts` has the #1165 block (:1956-2203). Its "defines exactly the two deploy roles" test (:2048-2055) must learn about a policy resource. The 6,144-character policy check (:1656-1669) must cover the new file.

## The design space

### Decision 1 — Mechanism

- **A. An explicit-Deny guard policy** in `github-oidc-deploy-roles`, attached to both deploy roles. A Deny overrides every Allow, so `iam.yml` stays as it is.
- **B. Narrow `iam.yml`'s Allows** to exact names. It's the clean end state, but `iam.yml` has 479 bytes of room, so it means restructuring a near-limit template that two live stacks depend on. A wrong narrowing breaks a deploy; a wrong Deny breaks one too, but it's isolated and quick to revert.
- **C. A permissions boundary on the deploy roles themselves.** It caps them, but a boundary is an allow-list of the whole deploy surface, which is far bigger to write and keep than a list of what to deny.

| | A guard Deny | B narrow Allows | C boundary on deploy roles |
|---|---|---|---|
| Out of the deploy roles' reach | Yes (#1165 stack) | No (lives in `portalai-iam`) | Yes, if owned there |
| Size of change | Small, additive | Large, near the limit | Large (whole surface) |
| Revert | Detach one policy | Re-apply `portalai-iam` | Remove the boundary |

**Lean: A.** It's the smallest change, out of reach of what it guards, and quick to revert. B stays a follow-up for least privilege.

### Decision 2 — What the guard denies

1. **IAM writes on the governing IAM**: every write action the deploy policies grant, on:
   - the operator roles and policies (`portalai-*-operator-*`, `portalai-operator-assume`);
   - `portalai-admin-require-mfa`;
   - every `portalai-deploy-*` policy.
2. **CloudFormation writes on the stacks CI never deploys:** `portalai-iam`, `portalai-iam-tagging`, `portalai-cost`.
3. **The other environment:**
   - dev may not write `stack/portalai-prod-*` or prod's `role/`, `policy/`, `instance-profile/portalai-prod-*`;
   - prod may not write `portalai-dev-*`, `portalai-dns-email` or `portalai-demo-toolpack` (prod deploys none of them).
4. **Attaching a managed policy outside an allow-list.** Deny `iam:AttachRolePolicy` (and `DetachRolePolicy` for symmetry) unless `iam:PolicyARN` is one of:
   - the env's own `portalai-<env>-task-policy` or `-task-execution-policy`;
   - the three AWS-managed policies above.

   The app stacks attach nothing else.

**Lean: all four.** Each matches a real boundary in the table above, and none touches what a deploy legitimately writes.

### Decision 3 — Bounding the roles a deploy may write

- **The gap the Deny alone leaves:** a deploy still writes the app roles' policies and passes those roles to ECS, EC2 and Lambda. So the deploy's real power is the most any app role could hold, and today nothing caps that.
- **A. A permissions boundary for app roles,** `github-oidc-deploy-app-boundary`, owned by `github-oidc-deploy-roles`. It allows only the services the app roles use: ECR pull, logs, the env's SSM parameters and Secrets Manager secrets, S3 buckets, SSM Session Manager, and Lambda logging.
  - Every app template sets `PermissionsBoundary` on its roles.
  - The guard then denies `CreateRole`, `PutRolePolicy`, `AttachRolePolicy` and `UpdateAssumeRolePolicy` on any role unless `iam:PermissionsBoundary` is that boundary.
  - It also denies `PutRolePermissionsBoundary` and `DeleteRolePermissionsBoundary` outright.
- **B. Constrain policy content.** IAM has no condition key on a policy document's content, so this can't be done.
- **C. Take IAM writes away from the deploys** and move app roles into an Admin-applied stack. It's sound, but every app-role change then needs an Admin, which is a bigger operating change than this fix.

**Lean: A.** It's the standard pattern for "may create roles, but never more powerful than X", and it's enforced by the same guard.
- It needs a rollout order: the app templates carry the boundary and are deployed **before** the guard starts requiring it, or deploys fail.
- The boundary's exact contents come from the app policies `backend.yml` already writes (`TaskManagedPolicy` :364, `TaskExecutionManagedPolicy` :315), plus bastion's and Lambda's managed policies.

### Decision 4 — Verifying it

- **A. Simulator checks in the runbook:** `aws iam simulate-principal-policy` on each deploy role, for each denied action and name, expecting `explicitDeny`, and for the legitimate ones (the env's own app stacks and roles), expecting `allowed`.
- **B. The same, automated in CI.** That needs AWS credentials in CI with simulate rights, which would add a credentialed job.
- **C. Static tests only.** These are needed anyway: `deploy-parity.test.ts` checks the guard covers each governing name, the cross-env patterns and the attach allow-list. Every app-template role must carry the boundary, and no deploy grant may match the guard or the boundary.

**Lean: C in CI, plus A as the smoke.** The static tests stop regressions in review. The simulator proves the live result, the same way #1191 was confirmed.

## Tradeoff comparison

|  | D1: guard Deny | D2: four denies | D3: app-role boundary | D4: static tests + simulator smoke |
|---|---|---|---|---|
| Spread to spec | Yes | Yes (exact names) | Yes (boundary contents, rollout order) | Yes |
| Touches app templates | No | No | Yes (`PermissionsBoundary`) | No |
| Admin apply | Yes | with D1 | Yes, after the app deploys | — |

## Recommendation

1. Add an explicit-Deny managed policy, `github-oidc-deploy-guard`, to `iam-deploy-roles.yml`, attached to both deploy roles by `Roles:`. It is split into a dev and a prod policy if one would pass 6,144 characters.
2. The guard denies:
   - the deploy policies' IAM write actions on the operator, MFA and `portalai-deploy-*` IAM;
   - CloudFormation writes on `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`;
   - each role's writes into the other environment's stacks and IAM;
   - `Attach`/`DetachRolePolicy` for any policy outside the allow-list (the env's two task policies and the three AWS-managed ones).
3. Add a permissions boundary, `github-oidc-deploy-app-boundary`, owned by the same stack.
   - Every role in `backend.yml`, `bastion.yml` and `demo-toolpack.yml` sets `PermissionsBoundary` to it.
   - Once those deploys have run, the guard denies role writes without that boundary, and any change to a role's boundary.
4. `deploy-parity.test.ts` pins:
   - the guard's coverage of each governing name and each cross-env pattern;
   - the attach allow-list;
   - that every app-template role has the boundary;
   - that no deploy-role grant matches the guard, the boundary or their stack;
   - that the `iam-deploy-roles.yml` policies stay within 6,144 characters.
5. `docs/AWS_CLI_OPS.md` documents the guard, the rollout order and the simulator checks. Then termination protection is turned on for `portalai-iam`, `portalai-iam-tagging` and `portalai-cost` (the guard stops the deploy roles turning it off).
6. **Public wording.** Docs, commits and the PR describe what is denied and why, not how the current grants could be misused.

## Open questions

1. **Does the boundary need to allow everything the task role does today?**
   - It must. A boundary narrower than the task policy silently drops the app's permissions in production.
   - **Lean:** derive the boundary from `TaskManagedPolicy`'s actions (by service, not by resource). Prove it with a dev deploy and an app smoke (uploads, SSM, secrets) before prod.
2. **Should the bastion and Lambda roles get explicit names** so the guard and tests can name them?
   - Auto-named roles still match `portalai-<env>-bastion-*` and `portalai-demo-toolpack-*`, and the boundary condition doesn't need the name.
   - **Lean:** no rename. Renaming replaces the roles.
3. **What happens to app roles that already exist without a boundary?**
   - The enforcing Deny would refuse the first deploy that writes them.
   - **Lean:** rollout order: (a) the boundary and the deny-governing-IAM guard; (b) the app templates set the boundary and deploy (dev, then prod at the next release); (c) the guard starts requiring the boundary.
4. **Should operators' PassRole be revisited?** The operator write policies pass only the env's task roles (:359, :402).
   - **Lean:** out of scope. It's already exact.

## Enterprise-scale considerations

- **Concurrency & correctness:**
  - IAM evaluation is per request, with no race.
  - The real ordering risk is the rollout (open question 3).
  - **Lean:** three applies, each verified with the simulator and a deploy.
- **Accuracy & auditability:** the guard is reviewed IaC in a stack only Admin applies, with drift detection (#1165), and CloudTrail records every denied call. **Lean:** document the simulator check list as the audit evidence for SOC 2.
- **Failure modes:** a guard that's too broad fails closed: a deploy gets `AccessDenied`. That's safe, and visible in the deploy log. **Lean:** prove each apply with `deploy-dev` before the prod release; revert by detaching the guard (Admin, one call).
- **Scale & unbounded growth:**
  - The policy has a 6,144-character limit, and an account has a managed-policy quota per role (default 10). The dev role holds 3 today, prod 4; the guard adds one or two.
  - **Lean:** a test on size, and split per env if needed.
- **Multi-tenancy:** N/A, because this is account IAM, not tenant data. The env split (dev/prod) is the isolation boundary here, and Decision 2.3 enforces it.
- **Contract stability:**
  - A new app stack that creates a role must set the boundary, or its deploy is refused.
  - **Lean:** the parity test names the rule, so the failure arrives in review, not at deploy.
- **Data lifecycle:** N/A, no data.

## What this doesn't decide

- **Narrowing `iam.yml`'s Allows to exact names** (Decision 1B). That's least-privilege cleanup with no change to the guarantee; it gets its own ticket once the guard holds.
- **Moving app roles out of the deploys** (Decision 3C): an operating-model change.
- **Credentialed simulator checks in CI** (Decision 4B): it adds a credentialed job, which needs its own security review.
- **Importing the GitHub OIDC provider** (#1165's out-of-scope item).

## Next step

`docs/DEPLOY_IAM_GUARD.spec.md` pins:
- the guard's exact statements and the attach allow-list;
- the boundary's actions;
- the app-template changes;
- the tests and the three-step rollout.

`docs/DEPLOY_IAM_GUARD.plan.md` slices it:
1. The guard denying governing IAM, the IAM stacks and the other env, with tests, applied and simulator-verified.
2. The boundary policy, and the app templates setting it, deployed to dev, then prod.
3. The guard requiring the boundary, applied and verified, then termination protection on the IAM stacks.

Each slice is a commit on `fix/1191-deploy-iam-guard`, with an Admin apply between them.
