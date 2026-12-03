# Upload access-log delivery and retention — Condensed design (#1202)

**Issue:** [EnterpriseBT/portal-ai#1202](https://github.com/EnterpriseBT/portal-ai/issues/1202) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** #1202 assumed the upload access logs were kept forever. They were never written: `portalai-{dev,prod}-uploads-access-logs` hold no objects and no versions (2026-12-03). `UploadBucket` names them as its log target, but they enforce bucket-owner ownership (no ACLs) and have no bucket policy, so S3's logging service can't deliver. The user chose to **fix delivery and keep the logs 90 days**. Packages: `infra/cloudformation` (`backend.yml`, `iam.yml`) and `packages/devops-cli`'s parity test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Log target | `infra/cloudformation/backend.yml` (`UploadBucket.LoggingConfiguration`) | `portalai-<env>-uploads-access-logs`, prefix `s3-access/`; live `get-bucket-logging` confirms it |
| Log bucket | `backend.yml` (`UploadAccessLogsBucket`) | Versioned, `BucketOwnerEnforced`, no bucket policy, no lifecycle. It also sets a `LoggingConfiguration` with only a prefix (`self-logs/`), which targets itself |
| Deploy grant | `infra/cloudformation/iam.yml` (`S3StackBuckets`, dev ~:809, prod ~:1146) | Holds `s3:PutBucket*` (incl. `PutBucketPolicy`), `GetBucket*`, `PutLifecycleConfiguration`; **not** `s3:DeleteBucketPolicy` (simulator: `implicitDeny` both envs) |
| Precedent | `infra/cloudformation/frontend.yml` (`FrontendBucketPolicy`) | A bucket policy the deploy already manages; same missing delete |

## Decision — how logs reach the bucket, and how long they stay

- **Delivery:** `UploadAccessLogsBucketPolicy` (`AWS::S3::BucketPolicy`) allows `logging.s3.amazonaws.com` `s3:PutObject` on `<log bucket>/s3-access/*` only, with `aws:SourceArn` = this env's `UploadBucket` (`!GetAtt UploadBucket.Arn`, so a rename can't silently stop delivery; code review) and `aws:SourceAccount` = this account. AWS's documented pattern for a bucket with ACLs disabled; nothing else may write.
- **Retention, two lifecycle rules** (as #1198, since S3 refuses the marker clean-up beside a day count):
  - `ExpireAccessLogs`: current objects after **90 days**, noncurrent versions after 1 day, incomplete multipart uploads after 1 day;
  - `RemoveExpiredDeleteMarkers`.
- **Self-logging removed:** the log bucket's prefix-only `LoggingConfiguration` would log the log bucket into itself, a loop AWS advises against, and the policy above wouldn't admit it anyway.
- **Rollback safety:** `s3:DeleteBucketPolicy` joins both deploy roles' `S3StackBuckets` (their own `portalai-<env>-*` buckets), so a failed update that created the policy can roll back. Code review split it into its own PR (#1205), merged and applied by Admin **before** this one merges, so the permission is live when `deploy-dev` first creates the policy.

## Plan — one slice

**Files**
- Edit: `infra/cloudformation/backend.yml`: `UploadAccessLogsBucketPolicy`; `UploadAccessLogsBucket` gains the lifecycle rules and loses its self-`LoggingConfiguration`.
- Edit, in #1205 (split out in code review): `infra/cloudformation/iam.yml`: `s3:DeleteBucketPolicy` in both `S3StackBuckets` (stays under the 51,200-byte limit).
- Edit: `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:
  - the log bucket has the two rules, with 90 days on current objects;
  - the policy allows only `logging.s3.amazonaws.com` `s3:PutObject` on `s3-access/*`, with `aws:SourceArn` the upload bucket and `aws:SourceAccount` the account;
  - (in #1205) each deploy role's `S3StackBuckets` holds `s3:DeleteBucketPolicy`.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: the upload-retention row names the access logs and their 90 days.
- New: `release-notes/unreleased/1202-upload-access-log-retention.md`, `kind: none`.

**Tests:** `cd packages/devops-cli && npm run test:unit`; `validate-template` on both templates. Before merge, apply the same policy and rules to a throwaway bucket pair (as #1198's probe).

## Smoke (after merge)

1. Precondition: #1205 is merged and Admin has applied `portalai-iam` from `main`, so both deploy roles hold `s3:DeleteBucketPolicy` before this merge's `deploy-dev` creates the policy (simulator: `allowed`). — backend
2. `deploy-dev` green; `UploadAccessLogsBucketPolicy` created, `UploadAccessLogsBucket` updated in place.
3. `get-bucket-policy` and `get-bucket-lifecycle-configuration` on `portalai-dev-uploads-access-logs` match the template.
4. An upload on app-dev, then within about an hour (S3 delivers access logs best-effort, usually within the hour) `aws s3 ls s3://portalai-dev-uploads-access-logs/s3-access/` lists log objects. — backend
5. Prod at the next release: steps 3–4 on `portalai-prod-uploads-access-logs`.

## Out of scope

- The frontend and site CloudFront log buckets (`<subdomain>.portalsai.io-access-logs`), also empty in app-dev; CloudFront standard logging needs ACLs, so that's a different fix. Filed as #1203.
