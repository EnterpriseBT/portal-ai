# Deploy roles manage CloudFront response-headers policies — Condensed design (#1339)

**Issue:** [EnterpriseBT/portal-ai#1339](https://github.com/EnterpriseBT/portal-ai/issues/1339) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** #1285 added a second CloudFront response-headers policy, for the chart sandbox, to `infra/cloudformation/frontend.yml`. Since #397, the deploy roles' only CloudFront grants have been distribution reads and invalidations. So every Deploy Dev since 2026-12-15 01:18 UTC has failed AccessDenied on `portalai-dev-frontend`, and app-dev has been stuck on #1302. Deploy Prod would fail the same way on the next release. The change is infra only: one account IAM template and its parity test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The new policy | `infra/cloudformation/frontend.yml:228-249` | `ChartSandboxResponseHeadersPolicy`, wired at :290 |
| CloudFront grants today | `infra/cloudformation/iam.yml:619-627`, `iam-tagging.yml:84-102` | Invalidation, distribution reads and tagging only |
| Infra policies | `infra/cloudformation/iam-deploy-infra.yml` | At IAM's 6,144-character managed-policy limit, which is why the email policy (#1184) got its own |
| Parity tests | `packages/devops-cli/src/__tests__/deploy-parity.test.ts` | Pin each deploy grant's scope |
| Attached policies | live | dev 6, prod 7, of a quota of 20 |

## Decision — a CloudFront policy per environment, scoped as far as IAM allows

The grant can't go into the infra policy, which is full. So `portalai-deploy-{dev,prod}-cloudfront` is a new managed policy in the same stack, retained like its siblings. It has three statements:

- `CloudFrontCreateHeadersPolicy`: `CreateResponseHeadersPolicy` on `*`. The create action takes no resource ARN; the policy simulator denies it on `response-headers-policy/*`.
- `CloudFrontStackPolicies`: `Get`/`GetConfig`/`Update`/`Delete` on `response-headers-policy/*`, and `Get`/`GetConfig` on `origin-access-control/*`.
- `CloudFrontOwnDistributions`: `UpdateDistribution` on `distribution/*`, but only where `aws:ResourceTag/Project = portalai` and `aws:ResourceTag/Env = <env>`. Every stack deploy sets those tags (#1160). The account also holds distributions that aren't ours (`portfolio*.btdev.io`), and those carry neither tag.

**The remaining risk, accepted:** response-headers policies take no tags, and IAM can't scope them by name. So the dev role could update or delete prod's headers policies. Assuming the dev role still needs a merge to `main` (`deploy-parity.test.ts`, #1165), and those policies are themselves stack-managed, so the next prod deploy restores them. Pinning prod's policy ids in the dev guard would break whenever a policy is replaced. CloudFront Function writes (the site stack) are still not granted, and a tripwire test lists the CloudFront types the stacks declare, so the next new type is a deliberate decision.

## Plan — 1 slice

**Files:** `infra/cloudformation/iam-deploy-infra.yml` (the two new policies); `packages/devops-cli/src/__tests__/deploy-parity.test.ts` (a `#1339` block covering: attached to its own role and retained; the response-headers actions and `UpdateDistribution` present, with no wildcard actions; distribution writes only by its own env's tags; the CloudFront type tripwire).

**Tests:** `npm run --workspace @portalai/devops-cli test:unit -- --testPathPattern deploy-parity`. Six of the new tests fail on `main`'s template.

## Smoke (manual, Admin)

1. `aws cloudformation validate-template --template-body file://infra/cloudformation/iam-deploy-infra.yml` returns `CAPABILITY_NAMED_IAM`.
2. As `Admin`, from this branch:
   ```bash
   aws cloudformation deploy --stack-name portalai-iam-deploy-infra \
     --template-file infra/cloudformation/iam-deploy-infra.yml \
     --capabilities CAPABILITY_NAMED_IAM --tags Project=portalai Env=shared
   ```
   The change set adds only `DeployDevCloudFrontPolicy` and `DeployProdCloudFrontPolicy`.
3. `aws iam list-attached-role-policies --role-name github-cicd-deploy-dev` lists `portalai-deploy-dev-cloudfront` (7 attached); for `-prod`, `portalai-deploy-prod-cloudfront` (8).
4. Re-run the last failed Deploy Dev (`gh run rerun <id> --failed`). `deploy-infra` updates `portalai-dev-frontend` (`ChartSandboxResponseHeadersPolicy` `CREATE_COMPLETE`), and the run goes green through `verify-login`.
5. `curl -sI https://app-dev.portalsai.io/` carries the #1285 `Content-Security-Policy` header.

Apply step 2 before merging. A merge triggers Deploy Dev, which fails until the policies exist.

## Out of scope

- CloudFront Function, cache-policy and key-group writes: nothing deploys a change to them yet. The tripwire test flags a new type.
- A prod-only guard deny on dev's access to prod's headers policies: see the accepted risk above.
