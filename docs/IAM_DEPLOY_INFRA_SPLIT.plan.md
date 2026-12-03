# Deploy roles' infra policies out of iam.yml — Plan

**TDD-sequenced implementation of the move.** The parity test first learns to follow the account IAM templates instead of literal lists. The two infra policies are then marked `Retain`, then moved into `iam-deploy-infra.yml` together with the guard entry that denies the deploy roles that stack. The docs and Admin runbook land last.

Spec: `docs/IAM_DEPLOY_INFRA_SPLIT.spec.md`. Discovery: `docs/IAM_DEPLOY_INFRA_SPLIT.discovery.md`. Issue: #1206. It builds on the shipped #1191 guard (`iam-deploy-roles.yml`) and #1205's `S3StackBuckets` test.

Four slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `chore/1206-iam-deploy-infra-split`**, one feature and one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Every test change is in one file, `packages/devops-cli/src/__tests__/deploy-parity.test.ts`. Run it through the package script, never raw jest:

```bash
cd packages/devops-cli && npm run test:unit -- --testPathPattern deploy-parity
cd packages/devops-cli && npm run lint && npm run type-check
```

Each slice:
1. write the failing tests;
2. make the smallest change that turns them green;
3. run them;
4. run `npm run lint && npm run type-check` at the boundary;
5. move to the next slice.

**Sequencing rationale.** Nothing deploys on merge; Admin applies the IAM stacks by hand. So the slices are ordered for test-first greenness, and the runbook reads each template state from its commit.

- **Slice 1:** the test constants, `stackNameOf`, and the derived guard check. This is a refactor of what exists today and is green throughout. Everything later relies on the tests following the templates.
- **Slice 2:** `Retain` on the two policies, still in `iam.yml`. This is the template state that runbook step 2 applies.
- **Slice 3:** the move and the guard entry together. The guard entry can't be red-first on its own, because the stack name it denies only exists once `iam-deploy-infra.yml` does. This is the template state for runbook steps 1, 3 and 4.
- **Slice 4:** docs and the runbook.

This **departs from the spec's "Next step"**, which put the guard entry in its own slice before `Retain`. The runbook order is unchanged: Admin applies the guard (`iam-deploy-roles.yml` from slice 3) before the `Retain` apply. The two are independent stacks, and all commits exist before the walk starts.

**No release note:** nothing under `apps/*/src`, `packages/core/src` or `packages/spreadsheet-parsing/src` changes (spec Key decision 7). No migration.

---

## Slice 1 — the tests follow the templates

The parity test stops naming template files in eight places. It reads stack names from the templates and finds the infra policies wherever they live. The template change is limited to `Metadata` on two templates.

**Files**

- **Edit `infra/cloudformation/iam.yml`:** add `Metadata: StackName: portalai-iam` before `Resources:`.
- **Edit `infra/cloudformation/iam-tagging.yml`:** add `Metadata: StackName: portalai-iam-tagging`.
- **Edit `deploy-parity.test.ts`:**
  - add `DEPLOY_GRANT_TEMPLATES = ["iam.yml", "iam-tagging.yml"]`, `ACCOUNT_IAM_TEMPLATES` and a `stackNameOf(file)` helper beside `loadIam` (`:100`);
  - point the eight list sites at the constants (spec *Surface* table);
  - derive the `DenyAccountStacks` names (`:2386-2390`) from `stackNameOf` plus `"portalai-cost"`;
  - replace the inline `Metadata.StackName` read at `:2188-2193` with `stackNameOf`;
  - look `S3StackBuckets` (`:3116`) up across `DEPLOY_GRANT_TEMPLATES`.

**Steps**

1. **Tests (spec cases 1, 2).**
   - `ACCOUNT_IAM_TEMPLATES` equals the set of `iam*.yml` files: green against today's three files.
   - Every `DEPLOY_GRANT_TEMPLATES` file declares a `Metadata.StackName` starting with `portalai-iam`: red, since neither has one.
2. **Implement:** add the two `Metadata` blocks. Green.
3. **Refactor (spec cases 5, 6, 7):** move the list sites, the guard check and the `S3StackBuckets` lookup onto the constants. Everything stays green, with assertions unchanged.
4. **Check that no test was lost:** list the `it(` / `it.each(` names before and after and diff them; only cases 1 and 2 may appear (`feedback_scripted_test_edits_diff_names`). Then run lint and type-check.

**Done when:**
- the deploy-parity suite is green;
- the eight literal lists are gone (`grep -n '"iam.yml", "iam-tagging.yml"'` finds only the constant);
- adding the `Metadata` blocks pushed `iam.yml` to only about 51,060 bytes, still under the limit.

**Risk:** the `Metadata` block costs `iam.yml` about 50 bytes of its 190 left. Keep the comment above it to one line.

---

## Slice 2 — `Retain` on the infra policies

This marks the two policies so that removing them from `portalai-iam` leaves them, and their attachments, in IAM.

**Files**

- **Edit `infra/cloudformation/iam.yml`:** add `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain` to `DeployDevInfraPolicy` (`:632`) and `DeployProdInfraPolicy` (`:970`).
- **Edit `deploy-parity.test.ts`:** the placement test, in the form that survives the move.

**Steps**

1. **Tests (spec case 3, location-free form).** `it.each(ENVS)`: across `DEPLOY_GRANT_TEMPLATES` there is exactly one resource named `portalai-deploy-<env>-infra`. It has `Roles: [github-cicd-deploy-<env>]`, and both its `DeletionPolicy` and `UpdateReplacePolicy` are `Retain`. Run; it fails on `Retain`.
2. **Implement:** add the four lines per policy. Green.
3. Run lint and type-check, and confirm `iam.yml` is still under 51,200 bytes (the size test). The four lines add about 120 bytes, which leaves roughly 20.

**Done when:** case 3 passes against `iam.yml`.

**Risk:** this is the tightest point. If slice 1's `Metadata` plus these lines exceed the limit, the size test fails here. In that case shorten the `iam.yml` header comments in this slice; that's a comment-only change, with no grant content touched.

---

## Slice 3 — move the policies, and the guard entry

**Files**

- **New `infra/cloudformation/iam-deploy-infra.yml`,** per spec *Surface*:
  - a `Description` and the account-global comment;
  - `Metadata: StackName: portalai-iam-deploy-infra`;
  - the section comment, reworded to say this is the infra half;
  - both policies moved verbatim, with `Retain`.
- **Edit `infra/cloudformation/iam.yml`:**
  - remove both policies and their sub-headers;
  - reword the section comment (`:488-495`) to point to `iam-deploy-infra.yml`;
  - change the `Description` to say the stack carries the *app* deploy policies.
- **Edit `infra/cloudformation/iam-deploy-roles.yml`:**
  - add `stack/portalai-iam-deploy-infra/*` to both `DenyAccountStacks` statements (`:340-342` and the prod equivalent);
  - add `iam-deploy-infra.yml` to the `Description` sentence on where the permissions live.
- **Edit `deploy-parity.test.ts`:**
  - add `"iam-deploy-infra.yml"` to `DEPLOY_GRANT_TEMPLATES`;
  - case 3 gains the location assertion.

**Steps**

1. **Tests.**
   - **Case 3:** add "the resource is in `iam-deploy-infra.yml` and not in `iam.yml`". It fails, because the file doesn't exist yet.
2. **Create the template and move the policies** (cut from `iam.yml`, paste into the new file). Some tests go red:
   - **The completeness test (case 1)** fails, because the new file isn't in the constants.
   - **The guard tests** (`IamManageStackRoles` / `CloudFormationStacks` minimums at `:2351-2397`) fail, because no constant lists the infra statements' new file.
   - **The infra-policy assertion in `S3StackBuckets`** fails for the same reason.
3. **Add the file to `DEPLOY_GRANT_TEMPLATES`.** Most tests go green.
   - **Still red: the derived `DenyAccountStacks` check (case 5)**, since `portalai-iam-deploy-infra` isn't denied yet. This is the test-first for the guard.
4. **Add the deny entry to both environments.** Green.
5. **Verify the move is pure.**
   - `git diff --color-moved=dimmed-zebra` shows the policy bodies as moved lines.
   - `iam.yml` is at most 35,000 bytes (`wc -c`).
   - Run lint and type-check.

**Done when:**
- the suite is green;
- `iam.yml` holds neither infra policy and is at most 35,000 bytes;
- the diff shows the move as pure;
- both guards deny the new stack.

**Risk:** a stray edit inside a moved document would change a live grant on import. That's why step 5's diff and runbook step 5's comparison against the live documents both exist.

---

## Slice 4 — docs and the Admin runbook

**Files**

- **Edit `docs/AWS_CLI_OPS.md`:**
  - **`:73`** names `iam-deploy-infra.yml` among the permission templates.
  - **`:104`** adds `portalai-iam-deploy-infra` to the guard's account-stack list.
  - **`:126`** adds it to the termination-protection list.
  - **Setup step 1** applies `portalai-iam-deploy-infra` on a fresh account (`deploy … --tags Project=portalai Env=shared`).
  - **Step 7** tags it.
  - **A new "Deploy-infra policies (#1206)" subsection** holds the one-time import runbook: spec *Runbook* steps 0–8, modeled on the #1165 steps at `:83-94`.
- **Edit `docs/PROD_DEPLOY.runbook.md:35`:** `portalai-deploy-prod-app` is in `iam.yml`, and `-infra` is in `iam-deploy-infra.yml` (stack `portalai-iam-deploy-infra`).
- **Edit `README.md:160`:** name the companion IAM stacks alongside `portalai-iam`.

**Steps**

1. **Tests:** none new; this slice changes prose only. Run `npm run lint:doc-pointers` if it covers these files, plus the deploy-parity suite, which scans durable `docs/` for permission copy.
2. Write the edits. Check them with `grep -rn "iam.yml" docs/AWS_CLI_OPS.md docs/PROD_DEPLOY.runbook.md README.md`: every mention says the right half.

**Done when:** no durable doc says the infra policies live in `iam.yml`, and the runbook names every command the smoke walk runs.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Test constants, `stackNameOf`, derived guard names, `Metadata` on two templates | Cases 1, 2 + refactored suite green; `it(` names diffed |
| 2 | `Retain` on both infra policies in `iam.yml` | Case 3 (location-free); size test |
| 3 | `iam-deploy-infra.yml`, `iam.yml` slimmed, guard entry | Cases 1, 3, 5 + guard minimums; pure-move diff; `iam.yml` ≤ 35,000 B |
| 4 | `AWS_CLI_OPS.md` runbook, `PROD_DEPLOY.runbook.md`, `README.md` | Docs grep |

## Cross-slice notes

- **When Admin applies (smoke, before merge, after all four commits):**
  - **Guard:** `iam-deploy-roles.yml` at slice 3.
  - **`Retain`:** `portalai-iam` at slice 2, `git show <slice-2 sha>:infra/cloudformation/iam.yml`.
  - **Removal:** `portalai-iam` at slice 3.
  - **Import:** `iam-deploy-infra.yml` at slice 3.

  Record the shas in the smoke doc. `main` must not merge until the walk finishes, so that `main` matches live.
- **Size budget:** slices 1 and 2 spend about 170 of the 190 bytes left in `iam.yml`, and slice 3 frees about 16.7 KB. If either early slice goes over, shorten the header comments; never touch a grant.
- **Formatting:** lint-staged runs Prettier on the test file at commit. YAML in `infra/` isn't in the format globs, so keep the indentation by hand (two spaces, matching `iam.yml`).
- **Reviews:** the security review is required, because this changes IAM ownership and the guard. Code review is required for a Task. Smoke is the runbook walk (all manual/backend, Admin MFA). Adversarial is worth keeping: probe a deploy role against the new stack and the moved policies.

## Next step

Implementation starts on `chore/1206-iam-deploy-infra-split` once discovery, spec and plan are confirmed. Slice 1 comes first, tests first, one commit per slice.
