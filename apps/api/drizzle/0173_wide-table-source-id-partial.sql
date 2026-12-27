-- #1442: a deleted record keeps its er__<entity> wide row (#450), but each
-- wide table's er__<entity>__source_id_unique index counted deleted rows, so
-- a write that created a record under a deleted record's key (a keyed
-- transform, REST sync, record create or import, entity_record_create)
-- failed with a duplicate key. entity_records' own index counts live rows
-- only; this makes every existing wide table's index match. New tables get
-- it from WideTableReconcilerService.ensureTable, whose CREATE ... IF NOT
-- EXISTS checks the name only and so never replaced the old index.
--
-- Per wide table:
--   1. A live wide row whose record is soft-deleted (a reap or delete whose
--      wide-row mark failed) takes the record's `deleted`, as 0149 does, so
--      the partial index doesn't count a row no read shows.
--   2. The index is rebuilt under its name, partial on `deleted IS NULL`.
--
-- A second run re-marks nothing and rebuilds the same index; a database with
-- no wide tables runs nothing. A table holding two live rows for one key
-- fails the build, and the migration's transaction rolls every table back,
-- rather than skipping it.
--
-- Not CONCURRENTLY (migrations run in one transaction). DROP INDEX takes an
-- ACCESS EXCLUSIVE lock on its table, and every lock is held until the whole
-- migration commits: each wide table refuses reads and writes from the moment
-- its index is dropped until the last table's index is built. The run takes
-- seconds at current sizes. A table an older API task creates after this runs
-- (a rolling deploy) is rebuilt by ensureTable, which boot runs for every
-- entity.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    WHERE c.table_schema = current_schema()
      AND c.table_name LIKE 'er\_\_%'
      AND c.column_name = 'deleted'
      AND EXISTS (
        SELECT 1 FROM information_schema.columns c2
        WHERE c2.table_schema = c.table_schema
          AND c2.table_name = c.table_name
          AND c2.column_name = 'entity_record_id'
      )
      AND EXISTS (
        SELECT 1 FROM information_schema.columns c3
        WHERE c3.table_schema = c.table_schema
          AND c3.table_name = c.table_name
          AND c3.column_name = 'source_id'
      )
  LOOP
    EXECUTE format(
      'UPDATE %I w SET "deleted" = er."deleted"
         FROM "entity_records" er
        WHERE er."id" = w."entity_record_id"
          AND er."deleted" IS NOT NULL
          AND w."deleted" IS NULL',
      t
    );
    EXECUTE format('DROP INDEX IF EXISTS %I', t || '__source_id_unique');
    EXECUTE format(
      'CREATE UNIQUE INDEX %I ON %I ("source_id") WHERE "deleted" IS NULL',
      t || '__source_id_unique',
      t
    );
  END LOOP;
END $$;
