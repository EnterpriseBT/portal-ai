# iam-deploy-infra-split — Smoke Suite

Smoke test for [#1206](https://github.com/EnterpriseBT/portal-ai/issues/1206). The deploy roles' infra policies (`portalai-deploy-{dev,prod}-infra`) move out of `iam.yml` into the new stack `portalai-iam-deploy-infra`, with their names, documents and attachments unchanged. The #1191 guard denies the deploy roles that stack.

**Branch under test:** `chore/1206-iam-deploy-infra-split` (PR [#1207](https://github.com/EnterpriseBT/portal-ai/pull/1207)).

This ticket changes IAM, not the app, so there is no dev stack and no browser walk:
- **§1:** repo checks the agent can run (`— backend`).
- **§2–§10:** the one-time Admin cut-over from `docs/AWS_CLI_OPS.md` → "Deploy-infra policies (#1206)", run against the live account. These are `— manual`: they need an `Admin` MFA session, and Admin applies the IAM stacks by design.

Walk §2–§10 **in order, in one sitting, before the PR merges**. They are not independent: each runbook step depends on the last.

Filing bugs: open an issue against `EnterpriseBT/portal-ai` with type `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout chore/1206-iam-deploy-infra-split && git pull --ff-only`. No `npm install`, build or migration is needed: nothing under `apps/` or `packages/*/src` (tests aside) changes.
- [ ] Record the two template commits. Steps 2–4 read their templates from them:
  - `RETAIN_SHA=51d57bb9` is "retain the deploy roles' infra policies";
  - `MOVE_SHA=d74daf4c` is "move … to iam-deploy-infra.yml".

  Confirm both with `git log --oneline main..HEAD`.
- [ ] Write out the step-2 and step-3 templates:
  ```bash
  git show $RETAIN_SHA:infra/cloudformation/iam.yml > /tmp/iam.retain.yml
  git show $MOVE_SHA:infra/cloudformation/iam.yml   > /tmp/iam.release.yml
  ```
  `/tmp/iam.retain.yml` is 51,163 bytes and `/tmp/iam.release.yml` is 34,819 (`wc -c`).
- [ ] An `Admin` session with MFA (`aws sts get-caller-identity` shows the `Admin` identity). Set the account and region: `ACCT=$(aws sts get-caller-identity --query Account --output text); REGION=us-east-1`.
- [ ] No `deploy-dev` run is in progress (`gh run list --workflow deploy-dev.yml --limit 3`).

### Fixtures

- [ ] The live state matches the pre-#1206 shape:
  - **`portalai-iam` still holds both policies:** `aws cloudformation describe-stack-resources --stack-name portalai-iam --query "StackResources[?contains(LogicalResourceId,'InfraPolicy')].[LogicalResourceId,PhysicalResourceId]"` lists `DeployDevInfraPolicy` and `DeployProdInfraPolicy`.
  - **The new stack doesn't exist yet:** `aws cloudformation describe-stacks --stack-name portalai-iam-deploy-infra` fails with "does not exist".

### Reset between runs

- [ ] None. The cut-over runs once. A failed step is recovered with the **Revert** block of the runbook, not by re-running from the top.

---

## §1 — Repository checks — backend

- [ ] **Sizes.** `wc -c infra/cloudformation/iam*.yml` shows:
  - `iam.yml` ≤ 35,000 (expected 34,819);
  - `iam-deploy-infra.yml` about 18,216;
  - every file under 51,200.
- [ ] **Placement.**
  - `grep -c "InfraPolicy:" infra/cloudformation/iam.yml` gives `0`.
  - `grep -n "ManagedPolicyName: portalai-deploy-.*-infra\|DeletionPolicy\|UpdateReplacePolicy\|Roles:" infra/cloudformation/iam-deploy-infra.yml` shows, for each policy, `DeletionPolicy: Retain`, `UpdateReplacePolicy: Retain`, its name and `Roles: [github-cicd-deploy-<env>]`.
- [ ] **Pure move.** `git diff main...HEAD --color-moved=dimmed-zebra -- infra/cloudformation/iam.yml infra/cloudformation/iam-deploy-infra.yml` shows both policy bodies as moved (dimmed) lines. The only plain additions inside them are the two `Retain` lines per policy.
- [ ] **Guard entry.** `grep -c "stack/portalai-iam-deploy-infra/\*" infra/cloudformation/iam-deploy-roles.yml` gives `2` (dev and prod `DenyAccountStacks`).
- [ ] **The parity test fails on a forgotten template.**
  1. `cp infra/cloudformation/iam-tagging.yml infra/cloudformation/iam-probe.yml`.
  2. Run `cd packages/devops-cli && npm run test:unit -- --testPathPattern deploy-parity`. Expect `✕ lists every iam*.yml template`.
  3. `rm infra/cloudformation/iam-probe.yml`, re-run, and expect all green.
- [ ] **CI is green on PR #1207:** `gh pr checks 1207`.

## §2 — Baseline (runbook step 0) — manual

For each `ENV` in `dev prod`, run and save the output (paste it into the PR):

- [ ] `aws iam get-policy --policy-arn arn:aws:iam::$ACCT:policy/portalai-deploy-$ENV-infra --query 'Policy.[DefaultVersionId,AttachmentCount,UpdateDate]'`. Record the `DefaultVersionId` as `V_<env>`; `AttachmentCount` is `1`.
- [ ] `aws iam get-policy-version --policy-arn arn:aws:iam::$ACCT:policy/portalai-deploy-$ENV-infra --version-id $V_<env> --query PolicyVersion.Document > /tmp/infra-$ENV.before.json`
- [ ] `aws iam list-attached-role-policies --role-name github-cicd-deploy-$ENV --query 'AttachedPolicies[].PolicyName' | sort > /tmp/attached-$ENV.before.txt`. It includes `portalai-deploy-$ENV-infra`.
- [ ] Run the **Simulator checks** table in `AWS_CLI_OPS.md` → "Guard and boundaries" for each deploy role (`--policy-source-arn arn:aws:iam::$ACCT:role/github-cicd-deploy-$ENV`), and save the decisions. Also record the row "a stack write on `portalai-iam-deploy-infra`" (`cloudformation:UpdateStack` on `arn:aws:cloudformation:$REGION:$ACCT:stack/portalai-iam-deploy-infra/x`). **Before the guard apply it is `allowed`**, which is the gap §3 closes.

## §3 — Guard (runbook step 1) — manual

- [ ] `aws cloudformation deploy --stack-name github-oidc-deploy-roles --template-file infra/cloudformation/iam-deploy-roles.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-execute-changeset`
- [ ] `describe-change-set` lists exactly two `Modify` rows, `GuardDev` and `GuardProd` (`AWS::IAM::ManagedPolicy`), with no `Add`, `Remove` or `Replacement`. Then run `execute-change-set` and `aws cloudformation wait stack-update-complete --stack-name github-oidc-deploy-roles`.
- [ ] The simulator row "a stack write on `portalai-iam-deploy-infra`" now returns `explicitDeny` for both deploy roles.

## §4 — Retain (runbook step 2) — manual

- [ ] `aws cloudformation deploy --stack-name portalai-iam --template-file /tmp/iam.retain.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-execute-changeset`
- [ ] The change set holds no `Remove` and no `Replacement`. If it says "No updates are to be performed", **stop and file a bug**: the `Retain` and `Metadata` changes didn't register, and §5 would delete the policies. Execute it and wait for `UPDATE_COMPLETE`.
- [ ] `aws cloudformation get-template --stack-name portalai-iam --query TemplateBody --output text | grep -A3 "InfraPolicy:"` shows `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain` under both policies.

## §5 — Release (runbook step 3) — manual

- [ ] `aws cloudformation deploy --stack-name portalai-iam --template-file /tmp/iam.release.yml --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared --no-execute-changeset`
- [ ] `describe-change-set` shows exactly two rows, both `Action: Remove`, for `DeployDevInfraPolicy` and `DeployProdInfraPolicy`, and nothing else. Re-check §4's `get-template` output for `Retain` first, then execute and wait for `UPDATE_COMPLETE`.
- [ ] **The policies are still live.** For each env:
  - `aws iam get-policy --policy-arn arn:aws:iam::$ACCT:policy/portalai-deploy-$ENV-infra` succeeds, and `DefaultVersionId` is still `V_<env>`;
  - `list-attached-role-policies` (sorted) is identical to `/tmp/attached-$ENV.before.txt` (`diff` prints nothing).
- [ ] `describe-stack-resources --stack-name portalai-iam` no longer lists either `InfraPolicy`.

## §6 — Import (runbook step 4) — manual

- [ ] Create the import change set:
  ```bash
  aws cloudformation create-change-set --change-set-type IMPORT \
    --stack-name portalai-iam-deploy-infra --change-set-name import-deploy-infra \
    --template-body file://infra/cloudformation/iam-deploy-infra.yml \
    --capabilities CAPABILITY_NAMED_IAM \
    --resources-to-import "[{\"ResourceType\":\"AWS::IAM::ManagedPolicy\",\"LogicalResourceId\":\"DeployDevInfraPolicy\",\"ResourceIdentifier\":{\"PolicyArn\":\"arn:aws:iam::$ACCT:policy/portalai-deploy-dev-infra\"}},{\"ResourceType\":\"AWS::IAM::ManagedPolicy\",\"LogicalResourceId\":\"DeployProdInfraPolicy\",\"ResourceIdentifier\":{\"PolicyArn\":\"arn:aws:iam::$ACCT:policy/portalai-deploy-prod-infra\"}}]"
  ```
- [ ] `aws cloudformation describe-change-set --stack-name portalai-iam-deploy-infra --change-set-name import-deploy-infra --query 'Changes[].ResourceChange.[Action,LogicalResourceId]'` gives exactly `[["Import","DeployDevInfraPolicy"],["Import","DeployProdInfraPolicy"]]`, with no `Modify`.
- [ ] `aws cloudformation execute-change-set --stack-name portalai-iam-deploy-infra --change-set-name import-deploy-infra`, then `aws cloudformation wait stack-import-complete --stack-name portalai-iam-deploy-infra`. The stack status is `IMPORT_COMPLETE`.

## §7 — Verify (runbook step 5) — manual

- [ ] **Drift.** `aws cloudformation detect-stack-drift --stack-name portalai-iam-deploy-infra`, then `describe-stack-resource-drifts --stack-name portalai-iam-deploy-infra --query 'StackResourceDrifts[].[LogicalResourceId,StackResourceDriftStatus]'`. Both policies are `IN_SYNC`.
- [ ] **Policy versions** (spec Key decision 6). For each env, `get-policy` gives `DefaultVersionId == V_<env>`. A higher version means the import rewrote the policy: **stop and file a bug**.
- [ ] **Documents.** For each env, `get-policy-version … --version-id $V_<env> --query PolicyVersion.Document > /tmp/infra-$ENV.after.json`, then `diff /tmp/infra-$ENV.before.json /tmp/infra-$ENV.after.json` prints nothing.
- [ ] **Attachments.** For each env, `list-attached-role-policies` (sorted) is identical to `/tmp/attached-$ENV.before.txt`.
- [ ] **Simulator.** Re-run §2's simulator checks. Every row's decision matches the baseline, except "a stack write on `portalai-iam-deploy-infra`", which is now `explicitDeny` (changed in §3).

## §8 — Tag and protect (runbook step 6) — manual

- [ ] `aws cloudformation update-stack --stack-name portalai-iam-deploy-infra --use-previous-template --capabilities CAPABILITY_NAMED_IAM --tags Key=Project,Value=portalai Key=Env,Value=shared`, then `wait stack-update-complete`.
- [ ] `aws cloudformation describe-stacks --stack-name portalai-iam-deploy-infra --query 'Stacks[0].Tags'` shows `Project=portalai`, `Env=shared`.
- [ ] `aws cloudformation update-termination-protection --enable-termination-protection --stack-name portalai-iam-deploy-infra`. Afterwards `describe-stacks … --query 'Stacks[0].EnableTerminationProtection'` gives `true`.
- [ ] Repeat §7's version check: the tag update did not create a policy version.

## §9 — Guard holds (runbook step 7) — manual

For each deploy role (`--policy-source-arn arn:aws:iam::$ACCT:role/github-cicd-deploy-$ENV`), `aws iam simulate-principal-policy --resource-arns arn:aws:cloudformation:$REGION:$ACCT:stack/portalai-iam-deploy-infra/x --action-names <action>` returns `explicitDeny`, with the matched statement `DenyAccountStacks`, for:

- [ ] `cloudformation:UpdateStack` and `cloudformation:DeleteStack`
- [ ] `cloudformation:CreateChangeSet` and `cloudformation:ExecuteChangeSet` (an IMPORT into the stack is refused too)
- [ ] `cloudformation:UpdateTerminationProtection`
- [ ] `iam:CreatePolicyVersion` and `iam:DetachRolePolicy`, run separately on `arn:aws:iam::$ACCT:policy/portalai-deploy-$ENV-infra`: `explicitDeny` (`DenyGoverningIam`). The moved policies stay unchangeable by the deploy roles.

## §10 — Deploy still green (runbook step 8) — manual

- [ ] `gh workflow run deploy-dev.yml --ref main`. Then `gh run watch` the new run: every job succeeds.
- [ ] Check CloudTrail for refusals to the dev deploy role during the run. `aws cloudtrail lookup-events --lookup-attributes AttributeKey=Username,AttributeValue=<the run's session name> --max-results 50 --query "Events[?contains(CloudTrailEvent,'AccessDenied')]"` returns `[]`. If the session name isn't to hand, use the role's events in the run window instead.

## §11 — Error & edge cases — manual

- [ ] **No early apply from `main`.** Before merge, check that nobody applied `portalai-iam` from `main` during the walk: `describe-stack-events --stack-name portalai-iam --max-items 20` shows only the §4 and §5 updates.
- [ ] **The policies weren't caught by another stack.** Before §6, `aws cloudformation describe-stack-resources --physical-resource-id arn:aws:iam::$ACCT:policy/portalai-deploy-dev-infra` fails with "not found in any stack". Repeat for prod.
- [ ] **The runbook warning reads correctly.** `docs/AWS_CLI_OPS.md` → "Deploy-infra policies (#1206)" says the walk finishes before merge, and warns that a `portalai-iam` apply from `main` before step 2 deletes the policies. Setup step 1 has its own fresh-account command for `portalai-iam-deploy-infra`.

---

## Sign-off

- [ ] Every section above verified, with §2 and §7 outputs pasted into PR #1207
- [ ] <date + name>: confirmed against the live account as `Admin`

## Bug-filing template

Section: · Expected: · Got: · Repro (exact command): · Identifiers (stack name, change-set name, policy ARN, `DefaultVersionId`):
