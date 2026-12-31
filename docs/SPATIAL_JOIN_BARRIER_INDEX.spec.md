# Spatial joins and indexes under view barriers — Spec

**Issue:** [EnterpriseBT/portal-ai#1470](https://github.com/EnterpriseBT/portal-ai/issues/1470) · Bug · **Discovery:** `docs/SPATIAL_JOIN_BARRIER_INDEX.discovery.md`

This spec pins four changes, in `apps/api` apart from one field check in `apps/web` and one Help entry in `packages/core`:
- wide tables hold live rows only;
- wide tables never hold a shape with a coordinate that isn't a finite number;
- session views carry a barrier only when a filter hides rows;
- the row-safe allow-list gains one checked spatial join form, lifted in every session that runs caller SQL.

It adds migration `0174`. #1469 merges first, and both ship in the same prod release.

## Key decisions (flag for review)

1. **Soft delete removes the wide row** (D1, confirmed 2026-12-29). The `entity_records` row keeps the record for retention; resurrection re-inserts the wide row. Nothing reads a deleted record's wide row.
2. **`deleted` leaves every `er__<entity>` table**, along with every `deleted IS NULL` predicate over a wide table. `__source_id_unique` becomes a full unique index again.
3. **The org guard is a table `CHECK`.** Each wide table gets `er__<id>__org_check CHECK ("organization_id" = '<org>')`. A session view reads the table with no guard qual.
4. **A view that hides nothing has no barrier.** Barriers remain on:
   - a curated view with a FilterGroup or SQL filter;
   - a composed pin's base view (#1389);
   - the `_meta_*` views.

   `__src_<n>` has no `WHERE` and no barrier, so `sourceBarrier` and `isRowSafeFilterSql` go.
5. **One allow-list function, `rowSafeStatement`, decides every lift.** It replaces `rowSafeSelect` and adds one join form (Surface). Its spatial predicates are `ST_Intersects`, `ST_Contains`, `ST_Within`, `ST_DWithin` and `&&`. Each takes 4326-typed geometry columns or one of four SRID-4326 constant forms, and a distance must be a non-negative numeric literal.
6. **Every session that runs caller SQL lifts the same way:** `runSqlQuery`, `explainSqlQuery`, tiles and dissolve. `barriersSafeToLift` returns every view to lift, and the cost probe lifts exactly what the run lifts.
7. **The join form is lifted only after a boot check passes.** It fails closed: if the check fails, the join form keeps its barriers and the API still boots. The check reads GEOS (`postgis_geos_version()` ≥ 3.13.0; app-dev and prod run 3.13.0) and runs every predicate over the shape corpus on the live database. The join lift is a speed feature, and a residency install on another PostGIS shouldn't lose its API over it; the barrier is the safe state. The check's corpus holds finite shapes only: a shape with a non-finite coordinate can't be in a wide table (decision 9), and a test pins that refusal instead.
8. **Public wording stays behaviour-only until #1469 ships.** Docs, comments, test names and commits say what changes, not how the gap worked.
9. **A wide table never holds a shape with an infinite or NaN coordinate** (decided 2026-12-29, after slice 6). A spatial condition can raise an error on such a shape: `ST_Intersects` between `LINESTRING(0 0, Infinity 0)` and an ordinary line does, on GEOS 3.14.1. A lifted join could then fail because of a row a view's filter hides. PostGIS stores such a shape when SQL hands it one (`1e999` in GeoJSON text, `NaN` in WKT). No application write path does so today, though only by accident of each path (Surface → Finite geometries). So a `CHECK` on every geometry column makes it a property of the table, which the lift can rely on whatever writers come later.

### Confirmed at spec review (2026-12-29)

After slice 6 (2026-12-29): finite coordinates are enforced at write and by a `CHECK` (decision 9), rather than dropping `ST_Intersects` from the form or keeping every join barriered.


1. **`deleted` is dropped in this release.** During the drain, an old task fails closed on a missing column. That beats an old task writing a tombstone that the new guard-free views would show. There is no production data at stake.
2. **The agent prompt names the index-served shapes.** `system.prompt.ts:1390` lists the uncast geometry predicates as the shapes that use the index. A `::geography` distance is plain SQL that doesn't use the index.
3. **Handle re-reads stay slow.** A display that re-sorts or filters a filtered-view spatial join keeps its barriers and runs slow. This is accepted, with no follow-up until a design partner hits it.

## Scope

### In scope

- Wide-table write paths: delete instead of tombstone. `ensureTable` gets the new shape and heals legacy tables.
- Migration `0174_wide-table-live-rows-only`.
- Session view DDL in `portal-sql.service.ts`, and the `deleted` predicates in `wide-table.repository.ts` and `bulk-transform.service.ts`.
- `rowSafeStatement` (parse util), `barriersSafeToLift` and `liftBarriersOf` (service), and the four session callers.
- `SpatialPredicateCheckService` plus `SPATIAL_SHAPE_CORPUS`.
- Finite geometries: the reconciler's per-column `CHECK`, the web field check, a Help troubleshooting entry, and a step in migration 0175.
- Tests, the 1M × 1K measurement, `DEPLOYMENT_SECURITY_REVIEW.md`, the agent prompt line, and the release note.

### Out of scope

- **Non-spatial caller conditions on filtered views** (`ILIKE`, casts, functions). They keep #1419's cost.
- **A handle re-read with a view wrapper** (`runSqlQuery` with `params.view`). Its server filters and sorts can be pushed into the scan, so that session lifts nothing. Accepted at review; no follow-up until a design partner hits it.
- **`::geography` casts.** They're outside the form; they never used the geometry index anyway.
- **A composed pin whose base view keeps its barrier.** Its index stays out of reach.
- **Editing 0173**, which is on main. 0174 supersedes its index.

## Surface

### Wide-table repository — `apps/api/src/db/repositories/wide-table.repository.ts`

Each tombstone method is renamed and becomes a `DELETE` with the same chunking and transaction posture. No compat aliases.

| Today | Becomes | Statement |
|---|---|---|
| `markDeletedByEntityRecordIds(ceId, ids, deletedAt, client)` `:933` | `deleteByEntityRecordIds(ceId, ids, client): Promise<void>` | `DELETE … WHERE "entity_record_id" IN (…)` per chunk; no-op without a table (#1232) |
| `markDeletedByConnectorEntity(ceId, client)` `:974` | `deleteByConnectorEntity(ceId, client): Promise<void>` | `DELETE FROM w USING entity_records er WHERE er.id = w.entity_record_id AND er.connector_entity_id = $ce AND er.deleted IS NOT NULL` |
| `markDeletedFromRecords(ceId, client): Promise<number>` `:1006` | `deleteFromRecords(ceId, client): Promise<number>` | chunked `DELETE … WHERE entity_record_id IN (SELECT … LIMIT chunk) RETURNING`, looped until 0 |
| `markDeletedFromRecordsBestEffort` `:1041` → `{ degraded, marked }` | `deleteFromRecordsBestEffort` → `{ degraded, deleted }` | event `wide-table.reap-delete-failed` |
| `markRowsOfDeletedRecordsForKeys(ceId, keys, client)` `:425` | `deleteRowsOfDeletedRecordsForKeys(ceId, keys, client)` | `DELETE … USING entity_records er WHERE w.source_id IN (…) AND er.deleted IS NOT NULL` |

Also in this file:
- The upsert drops `, "deleted" = NULL` (`:529-534`).
- The page read drops `AND w."deleted" IS NULL` (`:378`).

Every caller is renamed in the same commit: the delete tool `:126`, `record-batch-write.service.ts:135`, `entity-record-clear.processor.ts:53`, the three adapters, `layout-plan-draft.service.ts:628` and `layout-plan-commit.service.ts`.

### Reconciler — `apps/api/src/services/wide-table-reconciler.service.ts`

`ensureTable(connectorEntityId, client)` keeps its signature. Under `withEntityLock` it:
1. creates the table without `deleted`;
2. reads the entity's `organization_id` from `connector_entities`;
3. heals a legacy table (below);
4. ensures `__org_idx`;
5. ensures the full unique index `CREATE UNIQUE INDEX IF NOT EXISTS er__<id>__source_id_unique ON … ("source_id")`;
6. ensures `CHECK` `er__<id>__org_check`, added when `pg_constraint` lacks it.

`rebuildFullSourceIdIndex` is replaced by `healLegacyTombstones(quotedTable, quotedIndex, tx)`. When the table still has a `deleted` column (one an older task created mid-rollout), it:
1. deletes rows with `deleted IS NOT NULL`;
2. deletes rows whose record is deleted;
3. runs `ALTER TABLE … DROP COLUMN "deleted"`, which drops the partial index.

The reap query at `:321` becomes the `DELETE` form. Boot's `reconcileAll` heals every table.

### Finite geometries

A shape is **finite** when every X and Y coordinate is a finite number. Z and M aren't checked: no predicate in the join form reads them.

**The expression.** One helper owns it, `finiteGeometrySql(expr: string): string` in `wide-table-reconciler.service.ts`, and the `CHECK` and the preflight call it:

```sql
ST_Length(ST_MakeLine(ARRAY[
  ST_Points(ST_Scale(<g>, 1e-160, 1e-160)),
  ST_Points(ST_Scale(<g>, 1e-160, 1e-160))
])) < 'Infinity'::float8
```

Why it's sufficient:
- `ST_Points` lists every coordinate of every part: rings, holes, collection members and curves.
- The line through that list twice has a segment from every coordinate to the next, plus one from the last back to the first. So even a single point contributes a segment of its own.
- Any NaN coordinate makes its segments NaN, and so the sum. An infinite one makes the sum infinite, or NaN when `+∞` meets `-∞`.
- Postgres sorts NaN above every number, so `< 'Infinity'` refuses NaN as well as `∞`. The length is never negative, so one comparison is enough.
- An empty shape has length 0 and passes. A NULL gives NULL, which a `CHECK` passes.
- A bounding-box test (`ST_XMax(g) < 'Infinity'`, …) is not enough: a box can skip a NaN coordinate.

- Scaling X and Y by 1e-160 first keeps every finite coordinate below about 2e148. No segment length can then overflow, so a finite shape is never refused, even one with a huge coordinate. A reprojection can produce one: 3857 → 4326 of `(1e308, 1e308)` gives `3.96e286`. Infinity and NaN stay as they are.

It runs in PostGIS's own C code, with no GEOS call: about 27 µs for a 100-vertex polygon, the same order as the `ST_MakeValid` every GeoJSON write already runs.

**Write paths.** Checked against the running code during slice 7 (2026-12-29). No application path can store a non-finite shape today, so none changes behaviour; the `CHECK` is what holds the table.

| Path | Why it can't store one | Change |
|---|---|---|
| Sync, file import, record create/edit/batch write, revalidation, bulk geocode (through `upsertMany` / `updateMany` and the geometry audit) | They carry the value as JSON. A parsed `1e999` is `Infinity` in the API, and binding it sends `null`, as `NaN` would. A reprojection's output is finite or an error. | None; the audit is unchanged. A `null` coordinate is read by PostGIS as `0`, an existing behaviour outside this ticket. |
| Bulk transform writes (`upsertSuccesses`, `updateInPlace`, `fillByColumn`) | The same statement writes the record's data as `ST_AsGeoJSON(value)::jsonb`, which fails on a non-finite coordinate, so the target's batch fails (`BULK_TRANSFORM_TARGET_UPSERT_FAILED`) and nothing is written. | None. A test pins that nothing is written. |
| Column type change, `json → geometry` (`convertGeometryColumnType`) | `jsonb` stores numbers as finite decimals (`1e999` becomes digits), and the GeoJSON parser reads an oversized one as a large finite number. | None; the preflight is unchanged. |

**The `CHECK`.** Each geometry column gets `er__<id>__<h>_finite CHECK (<finiteGeometrySql(column)>)`. `<h>` is the first 14 hex characters of the md5 that `gistIndexName` uses, so the name is exactly 63 bytes and a long column name is never truncated into another's. A name with the column itself would pass 63 bytes for any column over 14 characters.

It's added `NOT VALID`, so adding it never scans the table. Rows already there are made finite first, in the same transaction, wherever any could exist. New writes are checked whether or not the constraint is validated.
- `applyAdds`: added with the column's GiST index. A new column is all NULL, so nothing needs blanking.
- `convertGeometryColumnType`: `json → geometry` adds it after the rewrite, since every shape parsed from `jsonb` is finite. `geometry → json` drops it before the `ALTER … TYPE`, since the expression can't take `jsonb`.
- `ensureTable`: for each geometry column whose `CHECK` is missing (a table an older task created mid-rollout), it sets non-finite values to NULL, then adds the `CHECK`. It's idempotent like the org check. The check is found by its column (`conkey`) and the `_finite` suffix, not by its exact name, so a renamed column's check is still found. Migration 0175 looks it up the same way.

**What the user sees.** Only the record form changes; no API message does, since no API path meets such a value.
- **`apps/web/src/utils/record-field-serialization.util.ts` changes.** `geoJsonGeometryError` refuses any coordinate that isn't a finite number: "GeoJSON coordinates must be finite numbers". Without it, `JSON.parse` turns `1e999` into `Infinity`, which `JSON.stringify` sends as `null`, and PostGIS reads a `null` coordinate as `0`. The shape is then saved in the wrong place, with no error.
- **`packages/core/src/content/troubleshooting.util.ts` gains an entry.**
  - Symptom: a record's map shape won't save.
  - Cause: the record form refuses a value that doesn't parse as a GeoJSON geometry, or that has a coordinate that isn't a finite number, which would otherwise be saved in the wrong place.
  - Fix: enter ordinary numbers, or correct the value at its source. Editing needs permission to edit the entity's records.

  Its findability alias is "geometry can't be stored".
- **Release note.** The existing `kind: fix` note gains: "A map shape with a coordinate that isn't a finite number is refused when you enter it, rather than saved in the wrong place."

### Session views — `apps/api/src/services/portal-sql.service.ts`

| Symbol | Contract |
|---|---|
| `orgGuardSql` `:672`, `columnTypesByKey` `:665` | Removed. |
| `buildTableViewStatements` `:642` | `where` is the rendered filter, `TRUE` or `FALSE`; never a guard. |
| Unfiltered / FilterGroup branch `:2091-2117` | `FROM er__<id> w` with `WHERE` only when a filter or base renders. `barrier: !!(filterWhere \|\| baseWhere)`. Enters `barrierViewColumns` only then. |
| `buildGuardedViewStatements` `:685` | `__src_<n>` is `SELECT <cols> FROM er__<id> w [JOIN entity_records r …]`, with no `WHERE` and no barrier. The `sourceBarrier` arg is removed. The curated view and `base` keep `security_invoker, security_barrier`. |
| `buildGuardedView` `:2538`, `buildComposedGuardedView` `:2600` | Stop computing `sourceBarrier`. The composed base keeps its #1419 rule. |
| `createdJoinSql` `:628` | Unchanged; the keyset index needs `r.deleted IS NULL`. |
| `viewSafeWithoutBarrier` `:545` | Replaced by `barriersSafeToLift`. |
| `SessionViewBuild.barrierViewColumns` | Replaced by `viewColumns` (column types of every curated session view, filtered or not) and `barrierViews` (the keys of those with a barrier). After slice 5 an unfiltered view has no barrier, and a join of a filtered and an unfiltered view must still parse. |
| `OpenSqlSessionOptions.liftBarrierOf?: string \| null` `:816` | Becomes `liftBarriersOf?: ReadonlyArray<string>`. `openSqlSession` runs `ALTER VIEW pg_temp.<v> RESET (security_barrier)` for each, before `beforeRole`. |

```ts
/** #1470: the views `cleanedSql` lets run without their barrier: every
 *  barrier'd view it reads, when `rowSafeStatement` accepts it (the join
 *  form only while `SpatialPredicateCheckService.joinsAllowed()`). With
 *  `geometryColumn` (tiles), that output column must be `geometry(…)`.
 *  [] otherwise. Never throws on a statement it can't parse. */
export function barriersSafeToLift(
  build: SessionViewBuild,
  cleanedSql: string,
  opts?: { geometryColumn?: string }
): string[];
```

Callers:
- **`runSqlQuery` `:2766`** passes `barriersSafeToLift(build, cleaned)` when `params.view` is absent, and `[]` when it's present. Its server wrappers are the implicit `LIMIT`, `ORDER BY` of output columns, `LIMIT 0` describe and `count(*)`. None adds a condition on a row.
- **`explainSqlQuery` `:2990`** passes the same value for the same SQL.
- **Tiles `portal-map-tile.service.ts:1281`** pass `{ geometryColumn: "geom" }`.
- **Dissolve `dissolve-precompute.processor.ts:284`, `:308`** pass it for the pipeline SQL. The two band queries wrap the pipeline in `WITH src AS (…)` and filter its output with `NOT ST_IsEmpty(…ST_SimplifyPreserveTopology(src.geom…))` and `ST_MakeValid(ST_SnapToGrid(…))`. Over a lifted view, those conditions could run on rows the view hides, so both become `WITH src AS MATERIALIZED (…)`. The count pass's only condition is `src.geom IS NOT NULL`, which can't fail.
- **Tile wrappers need no change.** Each reads the pipeline behind a `LIMIT`, a `GROUP BY` or a window function, so no wrapper condition reaches the view. The one condition before those boundaries is `src.geom && <envelope>`, which can't fail.

`resolveScopeHash` changes with the DDL, so every stored dissolve rebuilds once.

### Allow-list — `apps/api/src/services/portal-sql-parse.util.ts`

`rowSafeSelect` and `RowSafeSelect` (`:382`, `:455`) are renamed to:

```ts
export interface RowSafeStatement {
  /** Every session view it reads, each once. */
  views: ReadonlyArray<string>;
  /** Output column → type. */
  columns: ViewColumnTypes;
  /** True when it uses the join form or a spatial predicate. */
  spatial: boolean;
}
export function rowSafeStatement(
  statement: Node,
  views: ReadonlyMap<string, ViewColumnTypes>
): RowSafeStatement | null;
```

Today's single-view form is accepted unchanged. Added:

| Part | Accepted |
|---|---|
| `fromClause` | One `JoinExpr`, `JOIN_INNER` or `JOIN_LEFT`. `larg` and `rarg` are each a `RangeVar` of a session view, aliased or not; the same view twice needs two aliases. `quals` is one spatial predicate between the two sides. No `USING`, `NATURAL` or nesting. |
| Column refs | `alias.col`, or bare `col` when only one side has it. A name both sides have must be qualified. |
| `whereClause` | Today's row-safe conditions, plus spatial predicates, each column resolved to one side. |
| Spatial predicate | `FuncCall` named `st_intersects` / `st_contains` / `st_within` with two geometry args; `st_dwithin` with two geometry args and a distance; or `A_Expr` `&&` with two geometry args. Unqualified names only. No `agg_*`, `FILTER`, `OVER` or `VARIADIC`. |
| Geometry arg | A column whose type matches `^geometry\([A-Za-z]+, ?4326\)$`, or a constant: `'SRID=4326;…'::geometry` (`TypeCast` of an `A_Const` string starting `SRID=4326;`, case-insensitive), `ST_GeomFromText('…', 4326)`, `ST_SetSRID(ST_MakePoint(n, n), 4326)` or `ST_MakeEnvelope(n, n, n, n, 4326)`. `n` is an integer or float `A_Const`. |
| Distance | An integer or float `A_Const` ≥ 0. Not a string, cast or `NaN`. |
| `targetList` | Bare columns (renamed or not), `*` / `alias.*`, and `count(*)` (`agg_star`, no `DISTINCT`, `FILTER` or `OVER`). |
| `groupClause` | Bare columns (the join form only). |
| `sortClause` | Output column names or `count(*)` (both forms). |

Still refused: `LIMIT`/`OFFSET` in the statement, set operations, CTEs, sub-selects other than today's, `LATERAL`, and anything unnamed above.

### Boot check — `apps/api/src/services/spatial-predicate-check.service.ts` (new)

```ts
export type SpatialPredicateProbe =
  | { ok: true; geos: string }
  | { ok: false; geos: string | null; reason: string };

export class SpatialPredicateCheckService {
  static readonly MIN_GEOS = "3.13.0";
  /** Logs and never throws. */
  static async checkAtBoot(): Promise<SpatialPredicateProbe>;
  /** False until a passing probe. */
  static joinsAllowed(): boolean;
  static resetForTests(): void;
}
```

The probe:
1. Reads `postgis_geos_version()` and compares the numeric prefix with `MIN_GEOS`.
2. For each predicate, runs one statement over every ordered pair of `SPATIAL_SHAPE_CORPUS`. Corpus: valid and invalid polygons, a bowtie, a ring with a spike, `GEOMETRYCOLLECTION`s, empty shapes of each type, `ST_MakeValid` outputs, ±180/±90 extremes, an out-of-range finite coordinate. `ST_DWithin` runs at distances `0` and `1e9`.

The corpus is finite shapes only, because a wide table can't hold any other (Finite geometries). Instead of a non-finite shape, the corpus integration test pins that refusal: inserting a shape with an infinite or a NaN coordinate into a wide table's geometry column fails `23514`. A 24-shape version of this corpus ran clean on GEOS 3.14.1 on 2026-12-29.

Any error or a low version sets `ok: false`.

Logging and wiring:
- Events: `portal-sql.spatial-join-lift-ok` (info, `geos`) and `portal-sql.spatial-join-lift-disabled` (error, `reason`).
- The corpus lives in `apps/api/src/constants/spatial-shape-corpus.constants.ts`, shared with the integration test.
- `index.ts` calls `void SpatialPredicateCheckService.checkAtBoot()` beside the reader-role check (`:354`).

**How 3.13.0 is covered:** CI's `postgres-test` image (`imresamu/postgis:17-3.5-alpine`, a floating tag) ships GEOS 3.14.1 today. So the corpus test proves CI's GEOS, and the boot probe proves each environment's own. App-dev's post-deploy log line (`geos: "3.13.0-…"`) is the 3.13.0 evidence, and the smoke doc carries that step. Prod gets the same step after the release.

## Migration

**Numbering.** #1459's branch also adds a migration numbered `0174`. Whichever branch merges second renumbers its migration and regenerates the drizzle journal and snapshot. Take the number from main's latest migration when the migration slice is written; `0174` below is a placeholder.

`0174_wide-table-live-rows-only.sql` is a custom migration (`npm run db:generate -- --custom --name wide-table-live-rows-only`). Commit it with `meta/_journal.json` and its snapshot. For every `er\_\_%` table with `deleted`, `entity_record_id` and `source_id` columns (0173's discovery query):
1. `DELETE` rows whose record is deleted, then rows with `deleted IS NOT NULL`.
2. `ALTER TABLE … DROP COLUMN "deleted"`, which drops 0173's partial `__source_id_unique`.
3. `CREATE UNIQUE INDEX "<t>__source_id_unique" ON <t> ("source_id")`. Two live rows under one key fail the migration and roll every table back, as 0173 does.
4. `ADD CONSTRAINT "<t>__org_check" CHECK ("organization_id" = <org>)`. The org comes from `connector_entities` by the id in the table name, deleted entities included. A table with no entity row gets `RAISE NOTICE` and is skipped.
5. For each `geometry` column (from `pg_attribute`) whose `_finite` `CHECK` is missing, on every `er\_\_%` table, with or without `deleted`:
   - `UPDATE … SET <col> = NULL WHERE NOT (<finite expression>)`, the expression `finiteGeometrySql` writes, as literal text;
   - `ADD CONSTRAINT "<t>__<h>_finite" CHECK (…) NOT VALID`.

   `<h>` is computed in SQL as `left(md5(<column name>), 14)`, matching the reconciler. A test pins that `pg_get_constraintdef` of a migrated column equals the one `ensureTable` writes.

   A blanked value stays in its record's stored data. The next revalidation of that entity reports it as a geometry that can't be stored. There is no production data to lose (2026-12-21).

A second run finds no table with `deleted`, and no geometry column without its `CHECK`, so it does nothing.

**Locking.** Each table holds `ACCESS EXCLUSIVE` from its first `DELETE` until the migration commits, and 0173 runs in the same deploy just before it. Every wide table therefore refuses reads and writes from 0173's first `DROP INDEX` until 0174 commits. That takes seconds at current sizes. The `DELETE`s and the org `CHECK` scan add one pass per table. Step 5 adds one more pass per geometry column, the blanking `UPDATE` (about 2.7 s per 100K rows of 100-vertex polygons); its `CHECK` is `NOT VALID`, so it scans nothing more.

**Pre-release check.** Run it read-only on prod, via `portalops db psql --env prod --confirm-prod`. Expect zero rows of a wide table whose `organization_id` differs from its entity's. A non-zero count fails 0174, and with it the deploy.

**Rolling deploy.** Old tasks still read and write `deleted` until they drain. Their session reads and tombstone writes fail during that window. A table an old task creates is healed by the next `ensureTable`: boot reconcile, or that entity's next sync.

**Release (decided 2026-12-29).** The migration shipped as `0175_wide-table-live-rows-only` (#1459 holds `0174`). Step 5 is added to that same unreleased file. `deleted` is dropped in this release. Wide-table reads and writes from old tasks fail until those tasks drain, and that is accepted; the deploy runs at a quiet time. Before the release, run the pre-release check above on prod: zero wide-table rows whose `organization_id` differs from their entity's.

**Rollback.** A sync removes the wide-table row of a record the previous release deleted only for a day after this release. Every `ensureTable` (each deploy's boot reconcile, an entity's creation or reconcile) and the hourly search-index sweep, which visits every live entity, remove them until the retention purge has removed those records: `ENTITY_RECORD_RETENTION_DAYS` (30 by default) plus a day after this release. After that they only read the release time. A rollback that ends, with this release deployed again, inside that period needs nothing more: every entity is cleared within the hour. One that runs past it needs, once it ends, a manual clean-up: remove the wide-table rows of records deleted since this release.

If the migration fails with a deadlock, run the deploy again; the migration rolled back and nothing was applied.

No seed change.

## TDD test plan

Run from `apps/api`: `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`.

### Unit
- `__tests__/services/portal-sql-parse.util.test.ts`: `rowSafeStatement` accepts every row in the grammar table, one case each, including all four constant forms and distance 0. It refuses:
  - SRID 0 or an absent SRID;
  - a negative, string or `NaN` distance;
  - a `::geography` cast;
  - a three-way join, `USING`, `NATURAL`, `RIGHT` or `FULL` joins;
  - an ambiguous bare column;
  - a non-4326 geometry column, a text column;
  - `count(DISTINCT …)`, `sum`, `LIMIT`;
  - a schema-qualified `public.st_intersects`.

  Today's single-view cases still pass. ≈ 40.
- `apps/web` `__tests__/record-field-serialization.test.ts`: `geoJsonGeometryError` refuses `Infinity`, `-Infinity` and `NaN` at any depth, including a `GeometryCollection` member, and accepts finite coordinates. ≈ 4.
- `packages/core` Help tests: the new troubleshooting entry is found by "geometry can't be stored" (`help-findability.test.ts`). ≈ 1.
- `__tests__/services/spatial-predicate-check.service.test.ts` (new): version compare (`3.12.2` refused, `3.13.0` and `3.14.1` accepted); a query error gives `ok: false` and doesn't throw; `joinsAllowed` is false before the probe. ≈ 6.
- `__tests__/services/portal-map-tile.service.test.ts`, `portal-sql-scope-hash.test.ts`: `liftBarriersOf` passthrough; the hash changes with the DDL. ≈ 4.
- `__tests__/record-delete-wide-row.guard.test.ts`, `db/repositories/wide-table-reap-cascade.test.ts`, `wide-table-id-chunking.test.ts`, `queues/processors/entity-record-clear.processor.test.ts`, the adapter and tool tests: renamed methods; the guard now requires `deleteByEntityRecordIds(`. ≈ 8 edits.
- Bulk transform's source-scope tests (`assertConjunction` over `bulk-transform.service.ts:69-100`): the `WHERE` is org filter, fragment, cursor. ≈ 3.

### Integration
- `__integration__/services/portal-sql-view-session.integration.test.ts`:
  - an unfiltered view's DDL has no `WHERE` and no barrier, and a deleted record is absent from it;
  - a filtered-view join on `ST_Intersects` returns only rows visible on both sides;
  - #1419's failing-condition test still holds for a statement outside the form;
  - with `joinsAllowed()` false, the join form lifts nothing;
  - `explainSqlQuery` and `runSqlQuery` lift the same views.

  ≈ 8.
- `__integration__/services/spatial-predicate-corpus.integration.test.ts` (new): each predicate × every corpus pair returns without error on CI's GEOS, and the boot probe passes there. ≈ 6.
- `__integration__/db/repositories/wide-table.repository.integration.test.ts`:
  - delete removes the wide row and leaves `entity_records`;
  - resurrection re-inserts;
  - a new record under a deleted record's key writes;
  - the best-effort reap returns `deleted`.

  ≈ 6.
- `__integration__/services/wide-table-reconciler.service.integration.test.ts`: the new table shape, `CHECK` and full index; a legacy table (with `deleted`, partial index, tombstones) is healed; a row with another org is refused by the `CHECK`. ≈ 5.
- `__integration__/db/wide-table-live-rows-only.integration.test.ts` (new, replaces `wide-table-source-id-partial.integration.test.ts`): 0174 on legacy fixtures, a second run as a no-op, and a two-live-rows rollback. ≈ 5.
- `__integration__/queues/dissolve-precompute.processor.integration.test.ts`: a filtered-view dissolve still builds. ≈ 1.
- Finite geometries (≈ 9):
  - `__integration__/db/wide-table-geometry.integration.test.ts`:
    - a geometry column gets its `_finite` `CHECK` from `applyAdds`, and from `ensureTable` when missing;
    - `ensureTable` blanks a non-finite value first;
    - infinity and NaN inserts fail `23514`;
    - `geometry → json` drops the check, and `json → geometry` restores it;
    - finite shapes far outside the map's range, tiny, empty or curved are kept;
    - a transform writing `LINESTRING(0 0, NaN 0)` writes nothing for its batch.
  - `wide-table-live-rows-only.integration.test.ts`: step 5 blanks a non-finite value and adds the check; a second run is a no-op; the migrated definition equals `ensureTable`'s.

**Totals ≈ 109 cases** (≈ 78 new, the rest edits). Plans and timings are never asserted in suites.

## Acceptance criteria

Measured as in discovery: synthetic data, 1% deleted, filters hiding about half, median of 5, no parallel workers, recorded in the PR.
- [ ] Unfiltered `ST_Intersects` join at 1M × 1K is within 1.5× the pre-#1469 shape on the same database (discovery: 1,705 vs 1,491 ms).
- [ ] The same join with both views filtered is ≤ 1.5 s (discovery: 697 ms).
- [ ] `ILIKE`, `ST_DWithin` around a point, a non-row-safe tile over an unfiltered view, and a tile over a SQL-filtered view with a non-row-safe filter are each within 2× pre-#1469, at 1M.
- [ ] No session read returns a deleted record, and no wide table has a `deleted` column after deploy.
- [ ] Every geometry column of every wide table has its `_finite` `CHECK` after deploy, and no write path can store a shape with an infinite or NaN coordinate.
- [ ] A caller condition that fails on a filter-hidden row still never fails (#1419), lifted or not.
- [ ] With the boot probe failing, the join form keeps its barriers and the API serves.
- [ ] App-dev logs `portal-sql.spatial-join-lift-ok` with GEOS 3.13.0 after deploy; prod likewise after the release.
- [ ] `lint:release-notes` passes with `release-notes/unreleased/1470-spatial-join-barrier-index.md` (`kind: fix`): "Questions that match places across two views, and searches and maps over large views, are fast again."

## Risks & rollback

- **Allow-list widening.** Fail-closed by construction: any shape not in the table keeps every barrier. Detected by the refusal cases.
- **GEOS drift**, from an RDS minor upgrade or a residency install. The boot probe re-checks every boot and disables the join form, never the API.
- **Migration lock window.** Every wide table is locked between 0173 and 0174, as noted in the release journal. Rollback after 0174 means restoring a snapshot: deleted rows are gone from wide tables but kept in `entity_records`, so a rollback build would need a re-projection. No critical prod data (2026-12-21).
- **Rolling-deploy errors in old tasks.** Bounded by the drain, and healed by `ensureTable`.

## Files touched

- **New:**
  - `apps/api/drizzle/0174_wide-table-live-rows-only.sql` (+ journal and snapshot)
  - `apps/api/src/services/spatial-predicate-check.service.ts`
  - `apps/api/src/constants/spatial-shape-corpus.constants.ts`
  - a troubleshooting entry in `packages/core/src/content/troubleshooting.util.ts`
  - three new test files (above)
  - `release-notes/unreleased/1470-spatial-join-barrier-index.md`
- **Edit:**
  - `portal-sql.service.ts`, `portal-sql-parse.util.ts`, `portal-map-tile.service.ts`
  - `dissolve-precompute.processor.ts`
  - `wide-table.repository.ts`, `wide-table-reconciler.service.ts`, `bulk-transform.service.ts`
  - `apps/web/src/utils/record-field-serialization.util.ts`, the release note
  - the delete callers listed above
  - `index.ts`
  - `prompts/system.prompt.ts` (`:1390`): name the uncast geometry predicates (`ST_Intersects`, `ST_Contains`, `ST_Within`, `ST_DWithin` in SRID units, `&&`) as the index-served shapes; a `::geography` distance doesn't use the index
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` `:97`, `:158`, behaviour-only: views read live rows; a filtered view is a barrier; the join-form exception; confirm `portal-sql.spatial-join-lift-ok`
  - `apps/api/README.md` `:641` (the delete cascade note)
- **Delete:** `wide-table-source-id-partial.integration.test.ts`.

## Next step

`docs/SPATIAL_JOIN_BARRIER_INDEX.plan.md` slices this into about six commits on this branch:
1. the repository delete paths and their callers;
2. the reconciler shape and the heal;
3. migration 0174;
4. barrier-free unfiltered and `__src` views;
5. `rowSafeStatement` (landed as plan slice 6);
6. finite geometries at write and by `CHECK`, with migration 0175's step 5 (plan slice 7);
7. the boot check and corpus with `barriersSafeToLift` across the four callers (plan slice 8);
8. the docs, prompt and measurement (plan slice 9).
