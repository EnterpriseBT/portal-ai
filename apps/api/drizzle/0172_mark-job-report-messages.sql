-- #1423: a job's report ("Done — N records written in Xs.", "Cancelled at
-- N records. …", "Failed: …") is stored as an assistant message with no
-- model. The history replay now gives a report to the model as a note from
-- the platform, read from a `jobReport` marker on its text block, which
-- notifyJobTerminal writes from now on. This marks the reports already
-- stored, so their portals stop replaying them as the assistant's words.
--
-- A report is an assistant row with no model, no tool call, tool result or
-- cancelled-turn block, whose first block is text in one of the report
-- templates. The job id comes from its failures table when it has one.
-- Idempotent: a marked row is skipped.
UPDATE portal_messages AS m
SET blocks = jsonb_set(
  m.blocks,
  '{0,jobReport}',
  jsonb_strip_nulls(jsonb_build_object(
    'jobId', (
      SELECT b->'content'->>'jobId'
      FROM jsonb_array_elements(m.blocks) AS b
      WHERE b->>'type' = 'bulk-failures-table'
      LIMIT 1
    ),
    'status', CASE
      WHEN m.blocks->0->>'content' LIKE 'Done — %' THEN 'completed'
      WHEN m.blocks->0->>'content' LIKE 'Cancelled at %' THEN 'cancelled'
      ELSE 'failed'
    END
  ))
)
WHERE m.role = 'assistant'
  AND m.model IS NULL
  AND jsonb_typeof(m.blocks) = 'array'
  AND m.blocks->0->>'type' = 'text'
  AND NOT (m.blocks->0 ? 'jobReport')
  AND (
    m.blocks->0->>'content' LIKE 'Done — %'
    OR m.blocks->0->>'content' LIKE 'Cancelled at %'
    OR m.blocks->0->>'content' LIKE 'Failed: %'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(m.blocks) AS b
    WHERE b->>'type' IN ('tool-call', 'tool-result', 'turn-cancelled')
  );
