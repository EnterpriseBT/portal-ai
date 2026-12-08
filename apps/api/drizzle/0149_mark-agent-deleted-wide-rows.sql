-- #1232: the agent's entity_record_delete soft-deleted entity_records but
-- left each record's er__<entity> wide row live, so a record the agent
-- deleted stayed in every query, chart and map (every read filters the wide
-- row's own `deleted` since #450). The tool now marks the wide row in the
-- same transaction; this marks the rows already left behind.
--
-- For each wide table, a live wide row whose entity_records row is
-- soft-deleted takes the record's `deleted` timestamp, as
-- wide-table.repository's markDeletedFromRecords does. Only such rows change,
-- so a second run is a no-op, and a database with no wide tables (a fresh
-- one) runs nothing.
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
  LOOP
    EXECUTE format(
      'UPDATE %I w SET "deleted" = er."deleted"
         FROM "entity_records" er
        WHERE er."id" = w."entity_record_id"
          AND er."deleted" IS NOT NULL
          AND w."deleted" IS NULL',
      t
    );
  END LOOP;
END $$;
