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

## Decision: a CloudFront policy per environment, with writes named by id

The grant can't go into the infra policy, which is full. So `portalai-deploy-{dev,prod}-cloudfront` is a new managed policy in the same stack, retained like its siblings. It has three statements:

- `CloudFrontCreateHeadersPolicy`: `CreateResponseHeadersPolicy` on `*`. The create action takes no resource ARN; the policy simulator denies it on `response-headers-policy/*`.
- `CloudFrontReadAndRollback`: `Get`/`GetConfig` on response-headers policies and origin access controls, plus `DeleteResponseHeadersPolicy` for a rollback of a failed create. CloudFront refuses to delete a policy a distribution still uses.
- `CloudFrontOwnResources`: `UpdateDistribution` and `UpdateResponseHeadersPolicy` only on the env's two distributions (app, site) and their two headers policies, named by id.

**Not by tag.** The first draft conditioned `UpdateDistribution` on `aws:ResourceTag/Env`. The security review found that `iam-tagging.yml`'s `CloudFrontTagging` lets either role set any `Env`/`Project` value on any distribution. So a role could retag prod's distribution, or one of the account's unrelated `portfolio*.btdev.io` distributions, then repoint its origin. Ids live as long as their resource, so writes name them instead.

**What it costs:** a replaced distribution or headers policy, or a new headers policy once created (the chart sandbox's, on the next deploy of each env), fails its next *update* AccessDenied until `Admin` adds its id. That fails closed, and the deploy says so. Creating one never needs this.

**Remaining risks, accepted:**
- `DeleteResponseHeadersPolicy` on `*` could delete the other env's policy only while nothing uses it.
- The account's quota of 20 custom headers policies is shared, so one env's creates could use up slots the other needs. There are 4 today, 6 after both chart-sandbox policies exist.
- The tagging grant itself is unchanged and still lets a role write any tag values (cost attribution only, since no grant now reads those tags). It isn't widened here.
- A deploy changes no out-of-band edit to a resource whose template is unchanged. That's why no other env's headers policy is writable.

A tripwire test lists the CloudFront types the stacks declare. CloudFront Function writes (the site stack) are still not granted.

## Plan — 1 slice

**Files:** `infra/cloudformation/iam-deploy-infra.yml` (the two new policies); `packages/devops-cli/src/__tests__/deploy-parity.test.ts` (a `#1339` block covering: attached to its own role and retained; the response-headers actions and `UpdateDistribution` present, with no wildcard actions; writes only on the env's own ids, with no condition; no named resource shared between the roles and no `distribution/*`; the CloudFront type tripwire).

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
6. Note the new `portalai-dev-chart-sandbox-headers` id (`aws cloudfront list-response-headers-policies --type custom`). Add it to `DeployDevCloudFrontPolicy`'s `CloudFrontOwnResources` and `OWN_RESOURCES` in a follow-up, and do the same for prod after the next release.

Apply step 2 before merging. A merge triggers Deploy Dev, which fails until the policies exist.

## Out of scope

- CloudFront Function, cache-policy and key-group writes: nothing deploys a change to them yet. The tripwire test flags a new type.
- Tightening `CloudFrontTagging` to the env's own tag values: it grants nothing beyond cost attribution once no grant reads the tags. A separate hardening ticket if wanted.
