# Deploy roles' infra policies out of iam.yml — Discovery

**Issue:** [EnterpriseBT/portal-ai#1206](https://github.com/EnterpriseBT/portal-ai/issues/1206)

**Why this exists.** `infra/cloudformation/iam.yml` (stack `portalai-iam`) is 51,008 bytes. CloudFormation's inline-template limit is 51,200 bytes, so #1205 left about 190 bytes of room. The next IAM grant of more than a line or two fails the size check in `deploy-parity.test.ts`, and an inline `aws cloudformation deploy` refuses the template. #1160 hit the same wall and put the deploy roles' tagging grants into a new template, `iam-tagging.yml`. Those grants were new, though, so nothing had to move between stacks.

This ticket is harder because the policies already exist. `portalai-deploy-dev-infra` and `portalai-deploy-prod-infra` are live and attached to the deploy roles, and their names must survive. This is the split that moves two live managed policies into their own stack. It keeps the names and attachments, and the deploy roles never lose a grant along the way.

## The current shape

### iam.yml (`portalai-iam`, 1194 lines, 51,008 B)

| Piece | Location | Note |
|---|---|---|
| `DeployDevInfraPolicy` | `infra/cloudformation/iam.yml:631-832` | `portalai-deploy-dev-infra` (`:635`), `Roles: [github-cicd-deploy-dev]` (`:636`), about 8.2 KB |
| `DeployProdInfraPolicy` | `iam.yml:969-1172` | `portalai-deploy-prod-infra` (`:973`), `Roles: [github-cicd-deploy-prod]` (`:974`), about 8.5 KB |
| Attach-by-name rationale | `iam.yml:494-495` | "Attached by NAME to the existing console roles via the Roles property — no import" |
| Rest of the template | `iam.yml:1-498`, `:499` / `:833` | Operator user, roles and policies (about 22.6 KB); `DeployDevAppPolicy` / `DeployProdAppPolicy` (about 5.5 KB each) |
| Outputs | `iam.yml:1174-1194` | Operator ARNs only; nothing refers to the infra policies |

Neither infra policy has a `DeletionPolicy`. They use no Parameters or Conditions, only `!Sub` with pseudo-parameters. Both have the same Sids: `CloudFormationStacks` (`stack/portalai-*/*`, `:649-670`), `IamManageStackRoles`, `S3StackBuckets` and others. Moving both frees about 16.7 KB and leaves iam.yml near 34.3 KB.

### The companion stacks

| Template | Stack | Holds |
|---|---|---|
| `iam-tagging.yml` | `portalai-iam-tagging` | Deploy-role tagging and snapshot-prune policies, attached by `Roles:` (`:25`, `:176`, `:302`); operator tagging policies, exported and imported by iam.yml (`:318-325`, `iam.yml:371-378`) |
| `iam-deploy-roles.yml` | `github-oidc-deploy-roles` (deliberately not `portalai-*`, `:24-25`) | The deploy roles themselves, imported by #1165 with `Retain` (`:34-37`, `:60-63`) and carrying trust only, no `ManagedPolicyArns` (`:12-15`). Also the #1191 app boundaries, guards and boundary setters |

### The #1191 guard

`DenyAccountStacks` (`iam-deploy-roles.yml:328-343` dev, `:509-524` prod) denies every stack write on exactly `portalai-iam`, `portalai-iam-tagging` and `portalai-cost`. The deploy grant `stack/portalai-*/*` (`iam.yml:669`) would reach a new `portalai-iam-deploy-infra` stack, and nothing in the guard covers it yet.

`DenyGoverningIam` already lists `policy/portalai-deploy-*` (`:323`), so the policies themselves stay protected wherever they live. Termination protection on the account stacks is a manual step (`docs/AWS_CLI_OPS.md:126`).

### deploy-parity.test.ts (`packages/devops-cli/src/__tests__/deploy-parity.test.ts`)

- **Size check** (`:1678-1686`): globs every `*.yml`, so it covers a new template automatically.
- **Hard-coded file lists:** eight places spell out `["iam.yml", "iam-tagging.yml"]`:
  - `:1633` (snapshot deleters)
  - `:1657-1660` (6144-character policy limit)
  - `:2194` (no grant on `github-oidc-deploy-roles`)
  - `:2289` (`deployStatements`)
  - `:2302` (`governingNames`)
  - `:2735` (≤10 policies per role)
  - `:2789` (no IAM write on `*`)
  - `:2807` (no grant reaches the guards)
- **What happens if the new file is missed:** `deployStatements` would find no `IamManageStackRoles` or `CloudFormationStacks` statements, and the guard tests (`:2351-2397`) fail their minimum-count checks. That failure is loud, not silent.
- **`DenyAccountStacks` test** (`:2371-2397`): checks the deny against a hard-coded stack list (`:2386-2390`).
- **`S3StackBuckets` test** (`:3095-3131`): loads `iam.yml` only (`loadIam()`, `:100-106`) and looks the policy up by its `ManagedPolicyName`.
- **App-template checks:** `APP_TEMPLATES` (`:2831-2833`) skips files that start with `iam`.

### Wiring and docs

- **How the stacks are applied:** no workflow deploys or validates an `iam*` template. Admin applies them by hand (`README.md:160`, `docs/AWS_CLI_OPS.md:69`).
- **Docs that name the templates or stacks:**
  - `docs/AWS_CLI_OPS.md`: `:73` says the grants "stay in `iam.yml` and `iam-tagging.yml`"; the account-stack list at `:104`; termination protection at `:126`; the setup apply at `:309-313`; tagging at `:349`.
  - `docs/PROD_DEPLOY.runbook.md:35` says iam.yml defines `portalai-deploy-prod-{app,infra}`.
- **The precedent runbook:** the retain-then-import steps used for #1165 are at `docs/AWS_CLI_OPS.md:83-94`.

## The design space

### Decision 1 — Where the policies go

**A. New `iam-deploy-infra.yml`, stack `portalai-iam-deploy-infra`** (the issue's suggestion). Starts at about 17 KB.

**B. Fold them into `iam-tagging.yml`.** It would grow from 17.3 KB to about 34 KB. It mixes two concerns, and the next split simply happens there instead.

**C. Fold them into `iam-deploy-roles.yml`.** It would grow from 31.6 KB to about 48 KB, right back at the wall. It would also put grants into the stack that holds the guard against those grants.

| | A | B | C |
|---|---|---|---|
| Headroom after | iam.yml ~17 KB, new ~34 KB | iam-tagging ~17 KB | ~3 KB |
| New stack to guard and protect | Yes | No | No |
| Concerns stay separate | Yes | No | No: grants beside their guard |

**Lean: A.** It is the only option that leaves real headroom everywhere, and the `iam-` prefix keeps it out of `APP_TEMPLATES` for free. The cost is one more account stack, which the guard and termination protection must cover.

### Decision 2 — Stack name

**A. `portalai-iam-deploy-infra`** matches the existing account-stack naming. It falls inside the deploy grant's `portalai-*`, so it needs a `DenyAccountStacks` entry.

**B. A name outside `portalai-*`** (as `github-oidc-deploy-roles` did) is never reached by the grant at all.

**Lean: A**, with an explicit deny entry. The tags, cost views and docs all assume `portalai-*` for account stacks. `github-oidc-deploy-roles` sits outside on purpose: it holds the guard, and the guard must not depend on itself. The test change in Decision 4 makes a forgotten deny entry fail CI.

### Decision 3 — Cut-over

**A. Retain, remove, then import.**
1. Add `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain` to both policies in `iam.yml` and apply. This changes stack metadata only.
2. Remove both policies from `iam.yml` and apply. The stack lets go of them, but they and their `Roles:` attachments stay in IAM.
3. Create `portalai-iam-deploy-infra` with an `IMPORT` change set, following the #1165 runbook.
4. Add the stack's tags and turn on termination protection.

The deploy roles keep exactly the same attached policies throughout; only the owning stack changes. Between steps 2 and 3 the policies are unmanaged, but they are live and still attached.

**B. CloudFormation stack refactoring** (`create-stack-refactor` / `execute-stack-refactor`) moves resources between stacks in one operation. It is newer, this repo has never used it, and support for `AWS::IAM::ManagedPolicy` is unconfirmed.

**C. Create under new names, then delete the old ones.** This renames the policies, which the issue rules out. Every by-name reference would also need renaming: the tests, the simulator steps in the docs, and `DenyGoverningIam`'s glob. The duplicates would fit under the 10-policy limit, but the rename is the problem.

| | A | B | C |
|---|---|---|---|
| Keeps names | Yes | Yes | No |
| Deploy roles keep their grants at every step | Yes | Yes | Yes, with duplicates for a while |
| Precedent in repo | #1165 runbook | None | None |
| Unmanaged window | Minutes, between steps 2 and 3 | None | None |

**Lean: A.** It has a tested runbook here, and each step can be checked with `get-policy` / `list-attached-role-policies`. The unmanaged window is harmless: deploy roles can't edit these policies (`DenyGoverningIam`), and Admin is the one running the steps.

The template change lands as two commits:
- slice 1 adds `Retain` in `iam.yml`;
- slice 2 moves the policies, keeping `Retain` on them in the new template (an IMPORT requires it).

Admin applies from those commits in order. Nothing deploys on merge.

### Decision 4 — Test coverage for the next split

**A.** Add `"iam-deploy-infra.yml"` to each of the eight literal lists.

**B.** Add one shared constant, `DEPLOY_GRANT_TEMPLATES`, used at all eight sites. A test asserts that every `iam*.yml` except `iam-deploy-roles.yml` is in it. `DenyAccountStacks` is checked against the stack names those templates declare in `Metadata.StackName` (adding it where missing), plus `portalai-cost`.

**Lean: B.** A third split would otherwise repeat this survey. With B, a new IAM template that isn't wired into the guard fails CI by construction. The `S3StackBuckets` test switches from `loadIam()` to a policy lookup across the constant.

## Tradeoff comparison

|  | New template (D1-A) | `portalai-iam-deploy-infra` (D2-A) | Retain → remove → import (D3-A) | Shared constant (D4-B) |
|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes (runbook) | Yes |
| Changes a grant | No | No | No | No |
| Needs an Admin step | Yes | Guard apply | Yes, 4 steps | No |

## Recommendation

1. Move `DeployDevInfraPolicy` and `DeployProdInfraPolicy` unchanged into `infra/cloudformation/iam-deploy-infra.yml`, stack `portalai-iam-deploy-infra`. Keep the logical IDs, managed-policy names and `Roles:` attachments, and put `DeletionPolicy: Retain` / `UpdateReplacePolicy: Retain` on both.
2. Add `stack/portalai-iam-deploy-infra/*` to both environments' `DenyAccountStacks` in `iam-deploy-roles.yml`. Admin applies it before the new stack is created.
3. Cut over with retain, remove, import, as above. Before and after, record each policy's default version document and each deploy role's attached policies, and confirm they are unchanged. Then re-run the latest `deploy-dev`.
4. In `deploy-parity.test.ts`, replace the eight literal file lists with one `DEPLOY_GRANT_TEMPLATES` constant. Add a completeness test over the `iam*.yml` files, derive the `DenyAccountStacks` check from the templates' declared stack names, and look `S3StackBuckets` up across the constant.
5. Update `docs/AWS_CLI_OPS.md` (`:73`, `:104`, `:126`, setup step 1, step 7, plus a cut-over section modeled on `:83-94`) and `docs/PROD_DEPLOY.runbook.md:35`.

## Open questions

1. **Move the app policies too?** `DeployDev/ProdAppPolicy` is another ~11 KB, and moving it would leave iam.yml holding only operator access. **Lean: no.** ~17 KB of headroom satisfies the issue, and a second import doubles the live-IAM risk for no current need.
2. **Does an IMPORT re-write the policy?** CloudFormation doesn't update a resource during import, so there should be no new policy version. A later update to the stack may create one if CloudFormation's normalized document differs. **Lean: check `get-policy` `DefaultVersionId` before and after the import, and treat a new version as a mismatch to investigate.** The guard blocks any deploy-role path to an edit regardless.
3. **Release note?** Only `infra/` and a `packages/devops-cli` test change, and neither is in the paths `lint:release-notes` checks. **Lean: no entry.** Nothing changes for users.
4. **Does the new stack's `Env` tag follow `portalai-iam-tagging`?** **Lean: yes, `Env=shared`**, matching the other account stacks' tags (`docs/AWS_CLI_OPS.md:349`).

## Enterprise-scale considerations

- **Concurrency & correctness.** The only race is an Admin edit to these policies between steps 2 and 3. **Lean:** run the steps in one sitting. Deploy roles can't race it (`DenyGoverningIam`), and a `deploy-dev` run during the window is unaffected because attachments never change.
- **Accuracy & auditability.** CloudTrail records each apply and the import. **Lean:** paste the before and after policy versions and attachment lists into the PR as the simulator evidence the acceptance criteria call for.
- **Failure modes.** If step 3 fails, the policies stay live and unmanaged, so deploys keep working while the import is retried. If it can't be completed, rolling back means importing them back into `portalai-iam` with the same runbook. Every step fails toward the policies staying attached.
- **Scale & unbounded growth.** The number of policies per role is unchanged: no new policies, so the 10-per-role limit (`:2735`) is unaffected. D4-B removes the per-split survey cost.
- **Multi-tenancy.** N/A because these are account-level deploy grants; there is no customer or org data.
- **Contract stability.** Policy names, ARNs and attachments are unchanged, so nothing outside the IAM stacks notices.
- **Data lifecycle.** N/A because no data is created or retained. `Retain` on the moved policies is permanent and deliberate.

## What this doesn't decide

- **Any grant's content.** The issue rules it out. A grant that looks wrong while moving it becomes its own ticket.
- **Moving the app policies or the operator policies.** There's no size pressure once this lands (open question 1).
- **CI deploys or `validate-template` checks for the IAM stacks.** They stay Admin-applied by design; the parity test is the CI gate.

## Next step

`docs/IAM_DEPLOY_INFRA_SPLIT.spec.md` pins the template contract, the guard change, the test-constant contract and the Admin runbook. `docs/IAM_DEPLOY_INFRA_SPLIT.plan.md` then slices the work:
1. the shared test constant and completeness test, red on the guard check;
2. the `DenyAccountStacks` entry;
3. `Retain` on the two policies in `iam.yml`;
4. the move to `iam-deploy-infra.yml`, with the `S3StackBuckets` lookup and size headroom asserted;
5. the docs and runbook.

Slices 2–4 each carry an Admin apply step that the smoke doc walks.
