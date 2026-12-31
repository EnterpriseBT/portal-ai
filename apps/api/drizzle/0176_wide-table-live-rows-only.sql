-- #1470: a deleted record's er__<entity> wide row is now deleted with it, so
-- a wide table holds live rows only and needs no `deleted` column; each
-- table holds its entity's organization only, as a CHECK, so a read of the
-- table needs no organization condition; and each geometry column holds
-- shapes of a supported kind whose coordinates are all finite numbers, since
-- a spatial condition can fail on any other. New tables get this shape from
-- WideTableReconcilerService.ensureTable; this brings every existing table to
-- it.
--
-- Per wide table (an er__ table with entity_record_id and source_id):
--   1. If it still has `deleted`: the rows of deleted records and the rows
--      marked deleted are removed, then the column is dropped, which drops
--      0173's live-rows key index with it.
--   2. er__<entity>__source_id_unique is built over every row if missing.
--   3. er__<entity>__org_check is added if missing, holding
--      "organization_id" to the entity's organization (deleted entities
--      included). A table with no entity row is left without it, with a
--      notice.
--   4. Each geometry column without its er__<entity>__<hash>_finite CHECK
--      gets the CHECK, NOT VALID, then has any shape with an infinite or NaN
--      coordinate set to NULL, so the column satisfies it. The expression
--      and the name are the ones WideTableReconcilerService writes
--      (finiteGeometrySql, shapeCheckName). A blanked value stays in its record's data, and the
--      next revalidation reports it as a geometry that can't be stored.
--   5. Each geometry column without its er__<entity>__<hash>_kind CHECK gets
--      the CHECK, NOT VALID, calling portalai_supported_shape (created
--      first), then has any shape of another kind set to NULL. The kinds it
--      holds are a point, line or polygon, a multi form of one, or a
--      collection of those: SUPPORTED_SHAPE_KINDS in
--      spatial-shape-corpus.constants.ts, the kinds the API's spatial check
--      covers. The expression and the name are WideTableReconcilerService's
--      (supportedShapeSql, shapeCheckName).
--
--   6. The time this migration ran is recorded once, as the comment on
--      portalai_supported_shape ("Applied at <epoch ms>"). An API task still
--      on the previous release can leave the row of a record it deletes
--      after that. WideTableRepository.clearRowsOfDeletedRecords removes
--      rows of records deleted since then: before each reap for a day after
--      it; and each time ensureTable runs and in each hourly search-index
--      sweep, until the retention purge has removed those records
--      (ENTITY_RECORD_RETENTION_DAYS after it, plus a day). After that each
--      clear-up only reads the comment.
--   7. entity_records_entity_deleted_idx indexes each entity's deleted
--      records by when they were deleted, for those clear-ups. Not
--      CONCURRENTLY, as 0082: every migration runs in one transaction.
--
-- A second run changes nothing, and a table ensureTable already brought to
-- shape gets only what it lacks. Two live rows for one key, or a row under
-- another organization, fail the migration and its transaction rolls every
-- table back.
--
-- Locking: migrations run in one transaction. Each legacy table takes an
-- ACCESS EXCLUSIVE lock at its first DELETE and holds it until the migration
-- commits, and adding the CHECK takes the same lock on every other wide table.
-- Every wide table therefore refuses reads and writes from the moment it is
-- reached until the last table is done; with 0173 in the same deploy, from
-- 0173's first DROP INDEX. The DELETEs, the index build and the organization
-- CHECK's scan each read a table once, and the UPDATEs of steps 4 and 5 read
-- it once more each per geometry column (their CHECKs read nothing); the run
-- takes seconds at current sizes. Step 7's build reads entity_records once
-- and blocks writes to it until the migration commits. Old API tasks still name `deleted` until
-- they drain, and those reads and writes fail in that window; a table an old task creates is brought to shape by
-- ensureTable at the next boot reconcile or that entity's next sync.
-- A deadlock with an old task's write rolls the whole migration back, applying nothing; run the deploy again.
CREATE OR REPLACE FUNCTION portalai_supported_shape(g geometry)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $fn$
DECLARE
  i integer;
BEGIN
  IF g IS NULL THEN
    RETURN NULL;
  END IF;
  IF GeometryType(g) = 'GEOMETRYCOLLECTION' THEN
    FOR i IN 1 .. ST_NumGeometries(g) LOOP
      IF NOT portalai_supported_shape(ST_GeometryN(g, i)) THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END IF;
  RETURN GeometryType(g) IN (
    'POINT', 'LINESTRING', 'POLYGON',
    'MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON'
  );
END
$fn$;
--> statement-breakpoint
DO $$
BEGIN
  IF obj_description(
       'portalai_supported_shape(geometry)'::regprocedure, 'pg_proc'
     ) IS NULL THEN
    EXECUTE format(
      'COMMENT ON FUNCTION portalai_supported_shape(geometry) IS %L',
      'Applied at ' || (extract(epoch FROM now()) * 1000)::bigint
    );
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
  org text;
  col text;
  chk text;
  finite text;
  kind text;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    WHERE c.table_schema = current_schema()
      AND c.table_name LIKE 'er\_\_%'
      AND c.column_name = 'entity_record_id'
      AND EXISTS (
        SELECT 1 FROM information_schema.columns c2
        WHERE c2.table_schema = c.table_schema
          AND c2.table_name = c.table_name
          AND c2.column_name = 'source_id'
      )
    ORDER BY c.table_name
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns c3
      WHERE c3.table_schema = current_schema()
        AND c3.table_name = t
        AND c3.column_name = 'deleted'
    ) THEN
      EXECUTE format(
        'DELETE FROM %I w USING "entity_records" er
          WHERE er."id" = w."entity_record_id" AND er."deleted" IS NOT NULL',
        t
      );
      EXECUTE format('DELETE FROM %I WHERE "deleted" IS NOT NULL', t);
      -- destructive-ok: #1470 deleted records' wide rows are deleted with them; the column marked rows that no longer exist
      EXECUTE format('ALTER TABLE %I DROP COLUMN "deleted"', t);
    END IF;

    EXECUTE format(
      'CREATE UNIQUE INDEX IF NOT EXISTS %I ON %I ("source_id")',
      t || '__source_id_unique',
      t
    );

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = format('%I', t)::regclass
        AND conname = t || '__org_check'
    ) THEN
      SELECT ce."organization_id" INTO org
      FROM "connector_entities" ce
      WHERE ce."id" = substring(t FROM 5);
      IF org IS NULL THEN
        RAISE NOTICE 'wide table % has no connector entity; no organization check added', t;
      ELSE
        EXECUTE format(
          'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("organization_id" = %L)',
          t,
          t || '__org_check',
          org
        );
      END IF;
    END IF;

    FOR col IN
      SELECT a.attname
      FROM pg_attribute a
      WHERE a.attrelid = format('%I', t)::regclass
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND a.atttypid = 'geometry'::regtype
      ORDER BY a.attnum
    LOOP
      chk := t || '__' || left(md5(col), 14) || '_finite';
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_attribute a
          ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.conrelid = format('%I', t)::regclass
          AND c.contype = 'c'
          AND c.conname LIKE '%\_finite'
          AND a.attname = col
      ) THEN
        finite := format(
          'ST_Length(ST_MakeLine(ARRAY[ST_Points(ST_Scale(%1$I, 1e-160, 1e-160)), '
            || 'ST_Points(ST_Scale(%1$I, 1e-160, 1e-160))])) < ''Infinity''::float8',
          col
        );
        EXECUTE format(
          'ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID',
          t,
          chk,
          finite
        );
        EXECUTE format('UPDATE %I SET %I = NULL WHERE NOT (%s)', t, col, finite);
      END IF;

      chk := t || '__' || left(md5(col), 14) || '_kind';
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_attribute a
          ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.conrelid = format('%I', t)::regclass
          AND c.contype = 'c'
          AND c.conname LIKE '%\_kind'
          AND a.attname = col
      ) THEN
        kind := format('portalai_supported_shape(%I)', col);
        EXECUTE format(
          'ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID',
          t,
          chk,
          kind
        );
        EXECUTE format('UPDATE %I SET %I = NULL WHERE NOT (%s)', t, col, kind);
      END IF;
    END LOOP;
  END LOOP;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_records_entity_deleted_idx" ON "entity_records" USING btree ("connector_entity_id","deleted") WHERE deleted IS NOT NULL;
