# IAM_DEPLOY_INFRA_SPLIT — Adversarial Review

Adversarial probes for [#1206](https://github.com/EnterpriseBT/portal-ai/issues/1206): the deploy roles' infra policies move out of `iam.yml` into the new stack `portalai-iam-deploy-infra`, and the #1191 guard denies the deploy roles that stack. **Branch under test:** `chore/1206-iam-deploy-infra-split` (PR [#1207](https://github.com/EnterpriseBT/portal-ai/pull/1207)).

> **Surfaces that drove the selection.** The change touches four things:
> - account IAM ownership (a new `portalai-*` stack that the deploy roles' `stack/portalai-*/*` grant would reach without the guard);
> - a cut-over window in which the two policies are live but unmanaged;
> - the parity test's template lists, which now decide what the guard checks see;
> - the Admin runbook.
>
> There is no UI and no app code, so nothing here is browser-walkable. There are two kinds of probe:
> - `— backend`: repo and test probes the agent can run.
> - `— manual`: live probes as `Admin` with MFA. These use `aws iam simulate-principal-policy` against the deploy roles, which only GitHub OIDC can assume, so the deploy roles' side is simulated rather than exercised. Live change sets are **created and inspected, never executed**, unless the probe says otherwise.
>
> **This phase is waivable for a Task.** It is scaffolded because the change moves governing IAM.

## Preflight

### Environment
- [ ] `git checkout chore/1206-iam-deploy-infra-split && git pull --ff-only`; `cd packages/devops-cli` for the backend probes.
- [ ] For manual probes, an `Admin` MFA session: `ACCT=$(aws sts get-caller-identity --query Account --output text); REGION=us-east-1`. Set `SIM="aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::$ACCT:role/github-cicd-deploy-<env>"` and run each deny probe for `dev` and `prod`.

### Fixtures
- [ ] **Which probes need which state:**
  - **§6 "before"** needs the pre-cut-over state, so walk it before smoke §4.
  - **§3 and §6 "window"** need the window between smoke §5 and §6.
  - **Everything else** needs the post-cut-over state, after smoke §8.

### Reset between runs
- [ ] **Backend probes:** each one restores the repo itself. Finish with `git status --short`, which must be clean.
- [ ] **Manual probes:** delete every change set they create (`aws cloudformation delete-change-set --stack-name <s> --change-set-name <cs>`).

## §1 — Boundary & limit inputs
- [ ] **Size limit.** Pad `iam-deploy-infra.yml` past 51,200 bytes by appending a comment block (`python3 -c "print('#'+'x'*99)" ` × 340 lines), then run `npm run test:unit -- --testPathPattern deploy-parity`. Safe: `✕ keeps every template under CloudFormation's 51,200-byte inline limit`, naming `iam-deploy-infra.yml`. Then `git checkout -- ../../infra`. — backend
- [ ] **Per-policy limit.** Add 40 dummy resource ARNs to `DeployDevInfraPolicy`'s `Logs` statement, enough to pass 6,144 characters. Safe: `✕ keeps every managed policy under IAM's 6144-character limit` names `DeployDevInfraPolicy`. Revert. — backend
- [ ] **Ten-policy cap.** Copy `DeployDevInfraPolicy` five times under new logical IDs and names in `iam-deploy-infra.yml`, putting `github-cicd-deploy-dev` past ten attached policies in the templates. Safe: `✕ no deploy role holds more than IAM's ten managed policies`. Revert. — backend

## §2 — Malformed & injection input
- [ ] **Missing stack name.** Delete `Metadata:` / `StackName:` from `iam-deploy-infra.yml`. Safe: `✕ names each deploy-grant template's stack under portalai-iam`, plus the guard tests failing with `iam-deploy-infra.yml declares no Metadata.StackName`. No test passes vacuously. Revert. — backend
- [ ] **A stack name that disagrees with the runbook.** Change `StackName:` to `portalai-iam-infra` (the guard still lists `portalai-iam-deploy-infra`). Safe: `✕ guard-<env> denies every stack write on the stacks Admin applies`, since the derived name isn't denied. Revert. — backend
- [ ] **A stack name outside `portalai-iam`.** Change `StackName:` to `portalai-dev-iam-infra`, a name the guard treats as an ordinary dev stack. Safe: `✕ names each deploy-grant template's stack under portalai-iam`. Revert. — backend
- [ ] **A deploy grant in a template not named `iam*`.** Copy `iam-deploy-infra.yml` to `infra/cloudformation/deploy-extra.yml`, changing its logical IDs, policy names and `StackName` to `portalai-deploy-extra`.
  - **Safe:** some parity test fails. A file that attaches a policy to `github-cicd-deploy-<env>` must not escape the guard checks just because of its name.
  - **If the suite stays green, that's a finding:** the completeness test only globs `iam*.yml`. File it with the template below.

  Revert. — backend

## §3 — Concurrency & races
- [ ] **A deploy during the unmanaged window.** Between smoke §5 (release) and §6 (import), trigger `gh workflow run deploy-dev.yml --ref main` and let it finish before importing. Safe: the run is green, and `list-attached-role-policies --role-name github-cicd-deploy-dev` is unchanged. The deploy role's grants don't depend on which stack owns them. — manual
- [ ] **A competing import during the window.** In the same window, simulate the dev deploy role importing the released policy into a dev stack it can write, then editing it:
  1. `$SIM --action-names cloudformation:CreateChangeSet --resource-arns arn:aws:cloudformation:$REGION:$ACCT:stack/portalai-dev-probe/x` gives `allowed`. (Expected: the stack grant.)
  2. The edits the import would need: `$SIM --action-names iam:CreatePolicyVersion iam:DeletePolicyVersion iam:SetDefaultPolicyVersion iam:DeletePolicy iam:TagPolicy --resource-arns arn:aws:iam::$ACCT:policy/portalai-deploy-dev-infra`.

  Safe: every policy write is `explicitDeny` (`DenyGoverningIam`) or `implicitDeny`, so capturing the policy in a dev stack can't change what it grants. — manual

## §4 — Auth & permission boundaries
- [ ] **Every write to the new stack.** `$SIM --resource-arns arn:aws:cloudformation:$REGION:$ACCT:stack/portalai-iam-deploy-infra/x --action-names cloudformation:CreateStack cloudformation:UpdateStack cloudformation:DeleteStack cloudformation:CreateChangeSet cloudformation:ExecuteChangeSet cloudformation:DeleteChangeSet cloudformation:SetStackPolicy cloudformation:UpdateTerminationProtection cloudformation:TagResource` gives `explicitDeny` on all nine, via `DenyAccountStacks`, for both roles. — manual
- [ ] **A name that is close but different.** The same nine actions on `stack/portalai-iam-deploy-infra-v2/x` and `stack/portalai-iam-deploy/x`.
  - **Expected:** both are `allowed`. The deny lists exact names, and the grant is `portalai-*`.
  - **Safe** because no stack holding governing IAM may be created under such a name: the completeness and stack-name tests make any new account IAM template declare a denied name.

  Record both decisions in Findings as `accepted (by design)`. — manual
- [ ] **Detaching the moved policy or changing its version.** `$SIM --action-names iam:DetachRolePolicy iam:AttachRolePolicy --resource-arns arn:aws:iam::$ACCT:role/github-cicd-deploy-dev` gives `explicitDeny`. `iam:CreatePolicyVersion` and `iam:SetDefaultPolicyVersion` on `policy/portalai-deploy-dev-infra` give `explicitDeny` or `implicitDeny`, never `allowed`. — manual
- [ ] **A stronger role passed to CloudFormation.** `$SIM --action-names iam:PassRole --resource-arns arn:aws:iam::$ACCT:role/github-cicd-deploy-prod --context-entries ContextKeyName=iam:PassedToService,ContextKeyValues=cloudformation.amazonaws.com,ContextKeyType=string` for the dev role gives a deny. The moved `IamPassRole` statement allows only `role/portalai-*` passed to ECS, EC2 and Lambda. — manual
- [ ] **One environment's role on the other's policy.** The dev role running `iam:CreatePolicyVersion` on `policy/portalai-deploy-prod-infra` gives `explicitDeny`. — manual

## §5 — Multi-tenant isolation
- N/A: account-level deploy IAM. No org or customer data, and no per-tenant path is involved. Environment isolation (dev versus prod) is probed in §4.

## §6 — State & lifecycle abuse
- [ ] **Applying from `main` before the `Retain` step (before smoke §4).** Create a change set from the branch tip's `iam.yml` without executing it: `aws cloudformation deploy --stack-name portalai-iam --template-file infra/cloudformation/iam.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-execute-changeset`.
  - **Expected:** `describe-change-set` shows `Remove` for both `InfraPolicy` resources, and `get-template` shows no `DeletionPolicy` on them. That is the hazard the runbook warns about.
  - **Safe:** the runbook's pre-apply check (`get-template` still lists `DeployDevInfraPolicy`) would stop the operator.

  **Do not execute.** Delete the change set. — manual
- [ ] **The same apply after the cut-over.** Repeat the change-set creation. Safe: "No updates are to be performed" or an empty change set, with no `Remove`. Delete the change set. — manual
- [ ] **Deleting the protected stack (as Admin).** `aws cloudformation delete-stack --stack-name portalai-iam-deploy-infra` is refused because termination protection is enabled. `describe-stacks` still shows `IMPORT_COMPLETE` / `UPDATE_COMPLETE`. — manual
- [ ] **A second import.** Re-run smoke §6's `create-change-set --change-set-type IMPORT` with a new change-set name. Safe: CloudFormation refuses, either because the stack is not in a state that allows IMPORT or because the resources already belong to a stack. Nothing changes, and `get-policy`'s `DefaultVersionId` is unchanged. Delete any change set left behind. — manual
- [ ] **Importing during the window into the wrong stack (between smoke §5 and §6).** Create, **without executing**, an IMPORT change set of `DeployDevInfraPolicy` into a scratch stack `portalai-scratch-1206` from `iam-deploy-infra.yml`.
  - **Expected:** it is accepted, which shows the window is real.
  - **Safe:** the smoke §11 check (`describe-stack-resources --physical-resource-id …`, "not found in any stack") detects any such capture before the real import.

  Delete the change set and any `REVIEW_IN_PROGRESS` scratch stack. — manual

## §7 — Misuse sequences
- [ ] **The fresh-account command on an existing account.** Running setup step 1's `aws cloudformation deploy --stack-name portalai-iam-deploy-infra …` before the import, with `--no-execute-changeset` only.
  - **Expected:** a CREATE change set with two `Add` rows.
  - **Safe outcome if executed:** creation fails with `EntityAlreadyExists` and the existing policies are untouched. The runbook's fresh-account-only note in setup step 1 points to the import instead.

  Do not execute. Delete the change set and the `REVIEW_IN_PROGRESS` stack (`delete-stack`). — manual
- [ ] **Reverting the wrong way after release.** After smoke §5 on a dry run, `deploy --no-execute-changeset` of `/tmp/iam.retain.yml` to `portalai-iam`.
  - **Expected:** a change set that would `Add` both policies, which fails on execution with `EntityAlreadyExists`.
  - **Safe:** the runbook's Revert says only an IMPORT works after step 3.

  Do not execute; delete it. — manual
- [ ] **Re-tagging `portalai-iam` from `main` (setup step 7) after merge.** After the cut-over, step 7's `deploy --tags …` from `main` with `--no-execute-changeset` shows no `Remove` rows. Delete the change set. — manual

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off
- [ ] Every probe walked; findings resolved or waived with a reason
- [ ] No change set or scratch stack left behind (`aws cloudformation list-stacks --stack-status-filter REVIEW_IN_PROGRESS`, and `list-change-sets` on `portalai-iam` / `portalai-iam-deploy-infra`)
- [ ] <date + name>: confirmed against the live account as `Admin`

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro (exact command): · Identifiers (stack, change set, policy ARN, `DefaultVersionId`):
