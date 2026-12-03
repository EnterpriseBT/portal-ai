# Upload bucket lifecycle — Condensed design (#1198)

**Issue:** [EnterpriseBT/portal-ai#1198](https://github.com/EnterpriseBT/portal-ai/issues/1198) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Uploads are short-lived by design: the app deletes an upload's object when its import commits, and sweeps uncommitted uploads after 24 hours. Both paths say "the bucket lifecycle rule" backs them up, but none exists. The upload buckets are versioned, so every delete only adds a delete marker and the file stays as a noncurrent version forever. Prod holds 17 such files, every one "deleted" (2026-12-03). This adds the lifecycle rule to `infra/cloudformation/backend.yml`, a parity test in `packages/devops-cli`, and the docs that describe upload retention.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The bucket | `infra/cloudformation/backend.yml` (`UploadBucket`) | `VersioningConfiguration: Enabled` since the first template (d2c0c2e0); no `LifecycleConfiguration` |
| Delete on commit | `apps/api/src/services/file-upload-session.service.ts:784` (`markSessionCommitted`) | Fire-and-forget `deleteObject`; "residual objects are also swept by the bucket lifecycle rule" |
| Stale sweep | `file-upload-session.service.ts:740` (`sweepStaleUploads`) | Startup only; rows older than 24 h not `committed`; best-effort `deleteObject` |
| Org deletion | `apps/api/src/services/organization-delete.service.ts:378` (`cleanupS3`) | Best-effort `deleteObject` per key after the rows go |
| Readers | `file-upload-session.service.ts:135` (`getObjectStream`), `:292` (`headObject`) | Only within an upload session; nothing reads an object after commit or sweep |
| The API's delete | `apps/api/src/services/s3.service.ts:128` | `DeleteObjectCommand` with no `VersionId`, so a delete marker on a versioned bucket |
| Deploy grant | `infra/cloudformation/iam.yml:809` (`S3StackBuckets`, dev; prod `:1146`) | Already holds `s3:PutLifecycleConfiguration` on `portalai-<env>-*` |
| Public promise | `packages/core/src/content/faq.util.ts:280` | Deleting an organization destroys its uploads |

## Decision — what the rule expires, and whether versioning stays

- **A. Turn versioning off.** A versioned bucket can only be suspended, not unversioned, so the existing noncurrent versions would still need a rule.
- **B. Keep versioning, add a lifecycle rule.** Versioning keeps its use, recovering from an accidental overwrite or delete within a short window, and the rule bounds how long anything survives.

**Decision: B.** Two `LifecycleConfiguration` rules on `UploadBucket`, applying to the whole bucket. S3 refuses `ExpiredObjectDeleteMarker` in the same Expiration as a day count, so the marker clean-up gets its own rule:
- **Rule 1, `ExpireUploads`:**
  - `NoncurrentVersionExpiration: NoncurrentDays: 1`: a deleted or overwritten upload is gone a day later. That covers every app delete path and the backlog already there.
  - `ExpirationInDays: 7` on current objects: an upload whose delete failed, and whose 24-hour sweep never ran (it runs only at API startup), still expires. Seven days is well past any session; nothing reads an object after commit or sweep.
  - `AbortIncompleteMultipartUpload: DaysAfterInitiation: 1`.
- **Rule 2, `RemoveExpiredDeleteMarkers`:** `ExpiredObjectDeleteMarker: true`, removing a marker once no version is left behind it.

The `uploads-access-logs` bucket is out of scope here (see below).

## Plan — one slice

**Files**
- Edit: `infra/cloudformation/backend.yml`: `UploadBucket.LifecycleConfiguration` as decided, with a comment naming the two app delete paths it backs up.
- Edit: `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:
  - `UploadBucket` keeps versioning and has two enabled rules;
  - noncurrent versions expire within 1 day and current objects within 7, with the 7 days longer than the sweep's 24-hour staleness;
  - incomplete multipart uploads are aborted, and expired delete markers removed by a rule of their own.
- Edit: `apps/api/src/index.ts:194`: the comment names the rule as it now exists (one line, no behaviour change).
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`, SaaS baseline: upload retention (current objects ≤ 7 days, deleted versions ≤ 1 day).
- Edit: `deploy/helm/portalai/README.md`, `objectStorage.external.*`: recommend the same expiry on an external, versioned bucket.
- New: `release-notes/unreleased/1198-upload-bucket-lifecycle.md`, `kind: fix`, promising only what the rules guarantee (code review).
- Edit (code review): `file-upload-session.service.ts` sweeps hourly as well as at startup (`STALE_UPLOAD_SWEEP_INTERVAL_MS`), so a row is swept long before its object expires, and a parse whose object is gone answers `409 FILE_UPLOAD_S3_NOT_PRESENT`; `STALE_UPLOAD_MS` is exported and the parity test reads it.

**Tests:** `cd packages/devops-cli && npm run test:unit` (the parity test); `validate-template` on `backend.yml`.

## Smoke (manual, against app-dev, after the merge's `deploy-dev`)

1. `aws s3api get-bucket-lifecycle-configuration --bucket portalai-dev-uploads` shows the rule: noncurrent 1 day, current 7 days, expired delete markers removed, multipart abort 1 day.
2. `deploy-dev` is green: the change set updates `UploadBucket` in place (no replacement).
3. An upload on app-dev still works, presign → `PUT` → confirm (as in #1196's smoke).
4. One to two days later (S3 applies lifecycle rules asynchronously), `aws s3api list-object-versions --bucket portalai-dev-uploads --prefix uploads/` shows no noncurrent versions older than a day. — manual, later
5. Prod at the next release: steps 1 and 4 against `portalai-prod-uploads`, where the 17 noncurrent versions should be gone.

## Out of scope

- **The `uploads-access-logs` bucket.** It is versioned with no expiry either, and its logs name object keys (org id and file name). Its retention is an audit decision (how long access logs must be kept), not this bug; worth its own ticket.
- Changing the app's delete paths (`deleteObject` stays versionless; the rule does the purge).
- The FAQ wording: once the rule exists, "destroyed" holds within a day.
