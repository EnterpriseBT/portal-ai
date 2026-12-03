# Deploy roles' infra policies out of iam.yml — Spec

**Issue:** [EnterpriseBT/portal-ai#1206](https://github.com/EnterpriseBT/portal-ai/issues/1206) · **Discovery:** `docs/IAM_DEPLOY_INFRA_SPLIT.discovery.md`

This spec pins four things:
- the new `iam-deploy-infra.yml` template, stack `portalai-iam-deploy-infra`, which holds `portalai-deploy-{dev,prod}-infra` unchanged;
- the deploy-guard entry that keeps deploy roles off that stack;
- the two template lists `deploy-parity.test.ts` checks every account IAM template against;
- the Admin cut-over that moves the two live policies across stacks without renaming or detaching them.

## Key decisions (flag for review)

1. **New template, new stack** (D1-A, D2-A): `infra/cloudformation/iam-deploy-infra.yml`, applied as `portalai-iam-deploy-infra`. The app policies stay in `iam.yml` (Q1).
2. **Content and attachments do not change.** The logical IDs (`DeployDevInfraPolicy`, `DeployProdInfraPolicy`), managed-policy names, `Roles:` lists and policy documents move byte-for-byte. The section comment travels with them.
3. **Cut-over:** retain, remove, then import (D3-A), run by Admin from this branch's commits **before merge**, so `main` reflects the live end state. The policies keep `DeletionPolicy: Retain` / `UpdateReplacePolicy: Retain` permanently (an IMPORT requires it).
4. **Guard first.** `DenyAccountStacks` gains `stack/portalai-iam-deploy-infra/*` in both environments and is applied before the new stack exists. A deny on a not-yet-existing ARN is harmless.
5. **Tests follow the templates, not literals** (D4-B):
   - two module constants replace the eight hard-coded lists;
   - a completeness test fails when an `iam*.yml` template is missing from them;
   - the account-stack deny is derived from each grant template's `Metadata.StackName`.
6. **The import must not create a policy version** (Q2). Before and after, `DefaultVersionId` and the attached-policy lists are recorded in the PR; a new version is a smoke mismatch.
7. **No release note** (Q3): only `infra/`, a devops-cli test and docs change. **Stack tags:** `Project=portalai Env=shared` (Q4).

## Scope

### In scope
- The new `iam-deploy-infra.yml`, with the two policies removed from `iam.yml`.
- `Metadata.StackName` added to `iam.yml`, `iam-tagging.yml` and `iam-deploy-infra.yml`.
- The new deny entry in `iam-deploy-roles.yml`'s `DenyAccountStacks` (dev and prod).
- `deploy-parity.test.ts`: the constants, the completeness test, the derived deny check, the infra-policy placement test, and the `S3StackBuckets` lookup.
- Runbook and docs: `docs/AWS_CLI_OPS.md`, `docs/PROD_DEPLOY.runbook.md:35`, `README.md:160`.

### Out of scope
- Any change to a grant's content; moving the app or operator policies; CI deploys or validation of the IAM stacks.
- A permanent headroom threshold in tests. The 51,200-byte check stays the gate, and headroom is measured once in acceptance.

## Surface

### `infra/cloudformation/iam-deploy-infra.yml` (new)

```yaml
AWSTemplateFormatVersion: "2010-09-09"
Description: >
  Portals AI — the deploy roles' infra / CloudFormation-management policies
  (#397), moved out of iam.yml (#1206), which had reached CloudFormation's
  51,200-byte inline-template limit. Applied once out-of-band by an admin as
  "portalai-iam-deploy-infra", like "portalai-iam": a deploy role cannot
  grant its own policy, and the #1191 guard denies it this stack. The two
  policies were IMPORTED from portalai-iam with their names and attachments
  intact, so both keep DeletionPolicy: Retain.

# No Environment parameter: account-global, each env's role named literally.

# The stack name, for deploy-parity.test.ts: the guard's DenyAccountStacks
# must cover it.
Metadata:
  StackName: portalai-iam-deploy-infra

Resources:
  # <the "Replace AdministratorAccess…" section comment from iam.yml:488-495,
  #  reworded to say it is the infra half; the app half stays in iam.yml>
  DeployDevInfraPolicy:          # moved verbatim from iam.yml:631-832
    Type: AWS::IAM::ManagedPolicy
    DeletionPolicy: Retain
    UpdateReplacePolicy: Retain
    Properties:
      ManagedPolicyName: portalai-deploy-dev-infra
      Roles: [github-cicd-deploy-dev]
      PolicyDocument: …           # unchanged
  DeployProdInfraPolicy:         # moved verbatim from iam.yml:969-1172
    …                             # same shape, prod
```

No Parameters, Conditions or Outputs.

### `infra/cloudformation/iam.yml` (edit)

- **The policies leave:** `DeployDevInfraPolicy` and `DeployProdInfraPolicy` are removed, along with their `── dev/prod: infra …` sub-headers.
- **The template gets `Metadata: StackName: portalai-iam`**, placed after the header comments and before `Resources:`.
- **The section comment (`:488-495`) changes** to say the infra half lives in `iam-deploy-infra.yml`.
- **The `Description` changes** to say the stack carries the deploy roles' *app* policies.
- **Transitional state (slice 3 only):** the two policies carry `DeletionPolicy: Retain` / `UpdateReplacePolicy: Retain` in `iam.yml`. Admin applies that commit before the removal commit.
- **Target size:** about 34 KB, at least 16 KB below the limit.

### `infra/cloudformation/iam-tagging.yml` (edit)

Gains `Metadata: StackName: portalai-iam-tagging`. There are no resource changes.

### `infra/cloudformation/iam-deploy-roles.yml` (edit)

In both `DenyAccountStacks` statements (`:328-343`, `:509-524`), append:

```yaml
              - !Sub "arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/portalai-iam-deploy-infra/*"
```

Update the `Description` sentence "Permissions stay where they were: iam.yml and iam-tagging.yml…" to name `iam-deploy-infra.yml` too.

### `packages/devops-cli/src/__tests__/deploy-parity.test.ts` (edit)

Two module-level constants, beside `loadIam` (`:100`):

```ts
/** Account IAM templates whose policies attach to the deploy roles by name. */
const DEPLOY_GRANT_TEMPLATES = ["iam.yml", "iam-tagging.yml", "iam-deploy-infra.yml"] as const;
/** Every account IAM template: the grants plus the roles/guard stack. */
const ACCOUNT_IAM_TEMPLATES = [...DEPLOY_GRANT_TEMPLATES, "iam-deploy-roles.yml"] as const;
```

| Site | Today | Becomes |
|---|---|---|
| `:1633` snapshot deleters | `["iam.yml","iam-tagging.yml"]` | `DEPLOY_GRANT_TEMPLATES` |
| `:1657-1660` 6144-char limit | 3-file literal | `ACCOUNT_IAM_TEMPLATES` |
| `:2194` no grant on `github-oidc-deploy-roles` | 2-file literal | `DEPLOY_GRANT_TEMPLATES` |
| `:2289` `deployStatements` | 2-file literal | `DEPLOY_GRANT_TEMPLATES` |
| `:2302` `governingNames` | 2-file literal | `DEPLOY_GRANT_TEMPLATES` |
| `:2735` ≤10 policies per role | 3-file literal | `ACCOUNT_IAM_TEMPLATES` |
| `:2789` no IAM write on `*` | 2-file literal | `DEPLOY_GRANT_TEMPLATES` |
| `:2807` no grant reaches the guards | 2-file literal | `DEPLOY_GRANT_TEMPLATES` |
| `:2386-2390` account-stack names | 3-name literal | `stackNameOf(f)` for each `DEPLOY_GRANT_TEMPLATES` file, plus `"portalai-cost"` |
| `:3116` `S3StackBuckets` lookup | `loadIam()` | `DEPLOY_GRANT_TEMPLATES.flatMap(f => Object.values(loadIam(f).Resources))` |

The helper `stackNameOf(file): string` reads the template's `Metadata.StackName` and fails the test if it is absent. It replaces the inline read at `:2188-2193` too.

## Migration / Seed

There is no database schema change, so no migration and no seed. The "migration" here is the live IAM cut-over (Runbook below).

## Runbook (Admin, MFA session, run during smoke before merge)

| # | Step | Command / check | Expected |
|---|---|---|---|
| 0 | Baseline | For each env: `aws iam get-policy --policy-arn arn:aws:iam::<acct>:policy/portalai-deploy-<env>-infra` (`DefaultVersionId`); `get-policy-version` (document); `list-attached-role-policies --role-name github-cicd-deploy-<env>`; the `S3StackBuckets` / `CloudFormationStacks` simulator rows in `AWS_CLI_OPS.md` | Recorded in the PR |
| 1 | Guard | `aws cloudformation deploy --stack-name github-oidc-deploy-roles --template-file infra/cloudformation/iam-deploy-roles.yml --capabilities CAPABILITY_NAMED_IAM` | The change set modifies only the two guard policies |
| 2 | Retain | Deploy `portalai-iam` from the slice-3 commit (`git show <sha>:infra/cloudformation/iam.yml`) | Completes; no resource is replaced or removed |
| 3 | Release | Deploy `portalai-iam` from the slice-4 commit. Preview with `--no-execute-changeset` first | The change set shows exactly two `Remove`s, both the infra policies; after execution, `get-policy` still succeeds and the attachments match step 0 |
| 4 | Import | `create-change-set --change-set-type IMPORT --stack-name portalai-iam-deploy-infra --change-set-name import-deploy-infra --template-body file://infra/cloudformation/iam-deploy-infra.yml --capabilities CAPABILITY_NAMED_IAM --resources-to-import` with `DeployDevInfraPolicy` / `DeployProdInfraPolicy`, `ResourceIdentifier: {PolicyArn: …}` | `describe-change-set`: two `Import`s, no `Modify`; then `execute-change-set` |
| 5 | Verify | `detect-stack-drift` on the new stack; repeat step 0 | `IN_SYNC`; `DefaultVersionId`, documents and attachments match step 0 |
| 6 | Tag + protect | `update-stack --stack-name portalai-iam-deploy-infra --use-previous-template --capabilities CAPABILITY_NAMED_IAM --tags Key=Project,Value=portalai Key=Env,Value=shared`; `update-termination-protection --enable-termination-protection` | Stack tagged and protected |
| 7 | Guard holds | `simulate-principal-policy` for each deploy role: `cloudformation:UpdateStack` / `DeleteStack` on `stack/portalai-iam-deploy-infra/x` | `explicitDeny` |
| 8 | Deploy | Re-run the latest `deploy-dev` | Green |

**Rollback:**
- **Steps 1–3:** re-deploy the prior template. In step 3 the policies were retained, so re-adding them needs an IMPORT back into `portalai-iam`; the same command with `--stack-name portalai-iam` and `iam.yml`.
- **If step 4 fails:** the policies stay live, attached and unmanaged. Fix the template to match and retry.

## TDD test plan

All of it lives in `packages/devops-cli/src/__tests__/deploy-parity.test.ts`. Run it with `npm run test:unit -w @portalai/devops-cli -- --testPathPattern deploy-parity`; never raw jest.

### New cases
1. **`ACCOUNT_IAM_TEMPLATES` is exactly the `iam*.yml` files** in `infra/cloudformation` (set equality). This is red until the new template exists.
2. **Every `DEPLOY_GRANT_TEMPLATES` file declares a `Metadata.StackName`** starting with `portalai-iam`.
3. **`it.each(ENVS)`: the env's infra policy lives in `iam-deploy-infra.yml`**, with:
   - its logical ID and `ManagedPolicyName` `portalai-deploy-<env>-infra`;
   - `Roles: [github-cicd-deploy-<env>]`;
   - `DeletionPolicy` and `UpdateReplacePolicy` set to `Retain`;
   - and no `iam.yml` resource with that name. (2 cases.)

   In slice 3, before the move, the same assertion runs against `iam.yml`'s `Retain` only.
**Not a test: the documents are unchanged.** A test comparing them against git history would be brittle. Instead, the slice-4 commit's `git diff --color-moved` shows a pure move, and runbook step 5 compares the live documents.

### Changed cases
5. **The guard's account-stack check (`:2371-2397`)** derives its names from `stackNameOf` and so covers `portalai-iam-deploy-infra`. It is red until `iam-deploy-roles.yml` gains the entry. (2 cases.)
6. **`S3StackBuckets` (`:3095-3131`)** finds the policy across `DEPLOY_GRANT_TEMPLATES`; its assertions are unchanged. (2 cases.)
7. **The eight list sites switch to the constants.** Existing assertions are unchanged, and the guard tests' `>3` / `>10` minimums keep the infra statements in view.

**Totals ≈ 8 new or changed cases** (1 + 1 + 2 + 2 + 2), plus 8 refactored sites under existing assertions. After the refactor, diff the `it(` names before and after to confirm no test was lost.

## Acceptance criteria

- [ ] `iam.yml` is at most 35,000 bytes, and every template stays under 51,200 (the size test).
- [ ] `iam-deploy-infra.yml` holds both infra policies with unchanged names, roles and documents; `iam.yml` holds neither.
- [ ] Live: both policies belong to `portalai-iam-deploy-infra`, drift `IN_SYNC`, with `DefaultVersionId` and attachments identical to the baseline.
- [ ] The simulator rows in `AWS_CLI_OPS.md` give the same decisions as the baseline.
- [ ] Both deploy roles get `explicitDeny` on `UpdateStack` / `DeleteStack` for `portalai-iam-deploy-infra`, and the stack has termination protection.
- [ ] `deploy-dev` is green after the cut-over.
- [ ] `deploy-parity.test.ts` fails if a new `iam*.yml` template isn't in the constants, or its stack isn't denied.

## Risks & rollback

- **A deploy-dev run during the cut-over.** Attachments never change, so it is unaffected. Only an Admin edit inside the step 3–4 window could race, and the steps run in one sitting.
- **The import changes the policy.** CloudFormation doesn't update during an import, so this is caught by step 5's version comparison. If it happens, compare the documents and re-import from the matching template.
- **The removal deletes instead of retaining.** This only happens if step 2 was skipped. Step 3 is previewed with `--no-execute-changeset`, and its `Remove` rows are checked against the deployed template's `DeletionPolicy` (`get-template`) before execution.
- **A later deploy-role path to the new stack.** The derived guard test fails CI. The guard failure mode is fail-closed: a stack name the deny misses is a CI failure, not a silent grant.

## Files touched

- **New:** `infra/cloudformation/iam-deploy-infra.yml`
- **Edit:**
  - `infra/cloudformation/iam.yml`
  - `infra/cloudformation/iam-tagging.yml`
  - `infra/cloudformation/iam-deploy-roles.yml`
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`
  - `docs/AWS_CLI_OPS.md`:
    - `:73` (where the permissions live);
    - `:104` (the account-stack list);
    - `:126` (the termination-protection list);
    - setup step 1 (apply `portalai-iam-deploy-infra` on a fresh account, alongside `portalai-iam-tagging`);
    - step 7 (tags);
    - a new "Deploy-infra policies (#1206)" subsection with the one-time import runbook above.
  - `docs/PROD_DEPLOY.runbook.md:35`
  - `README.md:160`

## Next step

`docs/IAM_DEPLOY_INFRA_SPLIT.plan.md` sequences five TDD slices, each one commit:
1. the test constants and the completeness and `Metadata.StackName` tests, with `Metadata` added to `iam.yml` / `iam-tagging.yml`;
2. the derived guard check and the `DenyAccountStacks` entry;
3. `Retain` on the two policies in `iam.yml`;
4. the move into `iam-deploy-infra.yml`, with the placement test and the `S3StackBuckets` lookup;
5. the docs and runbook.

Runbook steps 1–3 apply from slices 2, 3 and 4; steps 4–8 follow slice 4 and are walked in the smoke doc.
