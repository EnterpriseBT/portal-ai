# Prod chart sandbox headers grant — Condensed design (#1507)

**Branch:** `chore/1507-prod-sandbox-headers-grant`

## Current shape

Since PR #1340, each deploy role may write (`cloudfront:UpdateDistribution`, `cloudfront:UpdateResponseHeadersPolicy`) only the CloudFront resources named by id in its `CloudFrontOwnResources` statement in `infra/cloudformation/iam-deploy-infra.yml`. A tag condition would be bypassable, because the tagging grant lets either role retag any distribution. `deploy-parity.test.ts` pins each role's list in `OWN_RESOURCES`.

v1.8.0's Deploy Prod (run 53040748649, 2026-12-31) created `portalai-prod-chart-sandbox-headers` (`96025805-ded4-49d1-b395-c9a5b3fc00b8`). Creating it needed no id, so the deploy passed. But the prod statement doesn't name it, so the next prod deploy that changes the policy fails `deploy-infra` with AccessDenied. That includes switching prod's CSP from report-only to enforce (#1285), if the switch touches the sandbox's headers. PR #1341 named dev's equivalent, and deferred prod's until the release that created it.

## Decision

Add the id to the prod `CloudFrontOwnResources` resources, beside `portalai-prod-frontend-headers` and `portalai-prod-site-headers`, and pin it in `OWN_RESOURCES.prod`. Nothing else changes.
- The statement keeps its two actions.
- The id isn't granted to the dev role: deploy-parity's no-shared-resource check still holds.
- The `CloudFrontReadAndRollback` wildcard is unchanged.

## Plan — 1 slice

1. `deploy-parity.test.ts`: pin the id in `OWN_RESOURCES.prod`. Run deploy-parity and see it fail on the prod role. Then add the ARN to the prod statement in `iam-deploy-infra.yml`, and see it pass.

No release note: no shipped source changes.

## Smoke (manual, against AWS)

Order matters, as for #1340: `Admin` applies the stack **before** merge. Merging alone changes nothing deployed, because the stack isn't applied by any workflow.

- [ ] Check that the live `portalai-iam-deploy-infra` template matches `main` before applying, so the apply carries only this change. — manual
- [ ] As `Admin`, create a change set for `portalai-iam-deploy-infra` from this branch's template. It shows exactly one modified resource, the prod CloudFront policy, and no replacement. Execute it. — manual
- [ ] `aws iam simulate-principal-policy` on `github-cicd-deploy-prod`: `cloudfront:UpdateResponseHeadersPolicy` on `response-headers-policy/96025805-ded4-49d1-b395-c9a5b3fc00b8` is `allowed`. — backend
- [ ] The same simulation on the dev role (`github-cicd-deploy-dev`) for that ARN is `implicitDeny`. The prod role is still denied on each dev id (`1de7f971…`, `8b5fcf6f…`, `5077f0bf…`) and on dev's distributions. — backend
- [ ] After merge, the next Deploy Dev is green. The next Deploy Prod is green too, at the CSP enforce switch or the next release. — backend

## Out of scope

- The CSP switch from report-only to enforce (#1285's follow-up).
