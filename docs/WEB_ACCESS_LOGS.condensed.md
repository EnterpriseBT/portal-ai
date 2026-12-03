# Web app and site access logs — Condensed design (#1203)

**Issue:** [EnterpriseBT/portal-ai#1203](https://github.com/EnterpriseBT/portal-ai/issues/1203) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The web app's and marketing site's access-log buckets have never received a log, in either environment. It is #1202's bug again, not a CloudFront one: `frontend.yml` and `site.yml` turn on **S3 server access logging** for the content bucket (`FrontendBucket`, `SiteBucket`) into `<subdomain>.portalsai.io-access-logs` under `s3-access/`, and those log buckets enforce bucket-owner ownership with no bucket policy, so S3's logging service can't write. CloudFront viewer logging is off on every distribution and isn't configured in either template. Packages: `infra/cloudformation` (`frontend.yml`, `site.yml`) and `packages/devops-cli`'s parity test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Web app log target | `infra/cloudformation/frontend.yml` (`FrontendBucket.LoggingConfiguration`) | → `FrontendAccessLogsBucket` (`app-dev.portalsai.io-access-logs`, `app.portalsai.io-access-logs`) |
| Site log target | `infra/cloudformation/site.yml` (`SiteBucket.LoggingConfiguration`) | → `SiteAccessLogsBucket` (`site-dev.`, `www.` …`-access-logs`) |
| Live state, all four log buckets (2026-12-03) | AWS | 0 objects, `BucketOwnerEnforced`, no policy, no lifecycle; each also points a prefix-only `LoggingConfiguration` at itself |
| Self-logging's stated reason | `frontend.yml` header comment | "so S3_BUCKET_LOGGING_ENABLED is satisfied". Nothing checks it: no repo guard, no AWS Config rule, Security Hub not enabled |
| Deploy grant | `infra/cloudformation/iam-deploy-infra.yml` (`S3StackBuckets`; moved out of `iam.yml` by #1206) | Already covers these buckets for `PutBucketPolicy`, `DeleteBucketPolicy` (#1205), `PutLifecycleConfiguration` |
| Precedent | `infra/cloudformation/backend.yml` (`UploadAccessLogsBucketPolicy`, #1202) | Delivered in dev 48 minutes after traffic |

## Decision — fix the S3 server access logs as #1202 did

- **Delivery:** `FrontendAccessLogsBucketPolicy` and `SiteAccessLogsBucketPolicy` let only `logging.s3.amazonaws.com` `s3:PutObject` under `s3-access/*`, with `aws:SourceArn` = `!GetAtt <content bucket>.Arn` and `aws:SourceAccount` = this account.
- **Retention:** 90 days, as #1202, in the same two rules (`ExpireAccessLogs`, `RemoveExpiredDeleteMarkers`).
- **No self-logging:** removed from both log buckets, and the frontend comment that justified it rewritten. Logging a log bucket into itself is a loop, and the new policies wouldn't admit it. Should Security Hub's S3.9 control ever be adopted, log buckets are its accepted exception.
- **One guard for every template:** `deploy-parity.test.ts` finds every bucket with a `LoggingConfiguration`. Each must name a destination; that destination needs the scoped logging-service policy and the 90-day rules. This replaces per-template copies of #1202's checks and catches the next logging bucket too.

**What these logs record:** S3 server access logs of the content buckets record the requests that reach the bucket, which is CloudFront's origin fetches (cache misses) through its OAC, not each viewer. Viewer-level logs are CloudFront standard logging, a separate feature, out of scope here.

## Plan — one slice

**Files**
- Edit: `infra/cloudformation/frontend.yml`, `site.yml`: the two policies, the lifecycle rules, no self-logging.
- Edit: `packages/devops-cli/src/__tests__/deploy-parity.test.ts`: the cross-template access-log guard.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: the retention row names the web access logs too.

**Tests:** `cd packages/devops-cli && npm run test:unit`; `validate-template` on both templates. No release note: nothing under the checked source paths changes.

## Smoke (after merge)

1. `deploy-dev` green: the frontend and site stacks create the policies and update the log buckets in place. — backend
2. `get-bucket-policy` / `get-bucket-lifecycle-configuration` on `app-dev.portalsai.io-access-logs` and `site-dev.portalsai.io-access-logs` match the templates, and `get-bucket-logging` on each log bucket is empty. — backend
3. Load app-dev and site-dev in a browser with a cache-busting path (so CloudFront fetches from the bucket); within about an hour, `s3-access/` log objects appear in both log buckets. — backend
4. Prod at the next release: steps 2–3 on `app.portalsai.io-access-logs` and `www.portalsai.io-access-logs`.

## Out of scope

- **CloudFront viewer logging** (per-request logs of who fetched what at the edge): a separate decision about cost and retention; worth its own ticket if wanted.
