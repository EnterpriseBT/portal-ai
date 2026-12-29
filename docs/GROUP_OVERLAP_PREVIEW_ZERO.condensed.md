# Group overlap preview reads 0% — Condensed design (#1461)

**Issue:** [EnterpriseBT/portal-ai#1461](https://github.com/EnterpriseBT/portal-ai/issues/1461) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `GET /api/entity-groups/:id/members/overlap` reads each link value from a record's `normalizedData` by the column definition's `key`, for the candidate entity and for every existing member. `normalizedData` is keyed by the field mapping's `normalizedKey`, so when the two differ every value reads `undefined` and the preview shows 0% overlap and no matches. Only the preview is affected; nothing is written. `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Overlap handler | `apps/api/src/routes/entity-group-member.router.ts` (`/overlap`) | `targetColDef.key` and `member.columnDefinition.key` index `normalizedData` |
| Group resolve | `apps/api/src/routes/entity-group.router.ts` | Already reads members by `fieldMapping.normalizedKey` |
| Overlap test | `apps/api/src/__tests__/__integration__/routes/entity-group-member.router.integration.test.ts` | Seeded `key` equal to `normalizedKey`, so it couldn't see the bug |

## Decision — read by the mapping's `normalizedKey`

Both sides read by the link field mapping's `normalizedKey`, as `entity-group.router.ts` does. The column definition is still loaded for its `type`, which `linkKey` uses to compare values.

## Plan — 1 slice

- **Files:** edit the handler above; release note `release-notes/unreleased/1461-group-overlap-preview.md` (`kind: fix`).
- **Tests:** the overlap test runs twice, with keys equal and with column keys that differ from the normalized keys (expects 1 match of 2 each). `npm run test:integration -- --testPathPattern entity-group-member.router` (from `apps/api`).

## Smoke (manual, against your dev stack)

1. Create two entities whose link columns hold some matching values, where the column definition's key differs from the field mapping's normalized key (e.g. map a source field `email` to a column definition keyed `work_email`).
2. Create an entity group with the first entity as a member, linked by that field.
3. Open **Add member**, pick the second entity and its link field: the overlap preview shows a non-zero percentage and the right number of matching records.
4. Repeat with an entity whose keys match: the preview is unchanged from before.

## Out of scope

- How the overlap percentage is calculated.
