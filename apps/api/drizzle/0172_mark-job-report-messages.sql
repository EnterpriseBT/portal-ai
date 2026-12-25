-- #1423: a job's report ("Done — N records written in Xs.", "Cancelled at
-- N records. …", "Failed: …") is stored as an assistant message with no
-- model. The history replay now gives a report to the model as a note from
-- the platform, read from a `jobReport` marker on its text block, which
-- notifyJobTerminal writes from now on. This marks the reports already
-- stored, so their portals stop replaying them as the assistant's words.
--
-- The text alone can't tell a report from a model reply that copied one:
-- replies saved before 0151 have no model either, and the copies are what
-- this fixes. So a row is marked only when the job it reports is found: an
-- assistant row with no model, no tool call, tool result or cancelled-turn
-- block, whose first block is text in a report template, written by the
-- creator of a job in the same portal that reached the template's status
-- (`completed_at`, or `updated` for a cancel) within the 10 seconds before
-- it. notifyJobTerminal writes the report as soon as the job ends. The job
-- id is that job's. A row with no such job is left as it was.
-- Idempotent: a marked row is skipped.
WITH candidates AS (
  SELECT
    m.id,
    m.portal_id,
    m.created,
    m.created_by,
    CASE
      WHEN m.blocks->0->>'content' LIKE 'Done — %' THEN 'completed'
      WHEN m.blocks->0->>'content' LIKE 'Cancelled at %' THEN 'cancelled'
      ELSE 'failed'
    END AS status
  FROM portal_messages AS m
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
    )
),
matched AS (
  SELECT c.id, c.status, j.id AS job_id
  FROM candidates AS c
  CROSS JOIN LATERAL (
    SELECT j.id
    FROM jobs AS j
    WHERE j.metadata->>'portalId' = c.portal_id
      AND j.created_by = c.created_by
      AND j.status::text = c.status
      AND COALESCE(j.completed_at, j.updated) BETWEEN c.created - 10000 AND c.created
    ORDER BY COALESCE(j.completed_at, j.updated) DESC
    LIMIT 1
  ) AS j
)
UPDATE portal_messages AS m
SET blocks = jsonb_set(
  m.blocks,
  '{0,jobReport}',
  jsonb_build_object('jobId', matched.job_id, 'status', matched.status)
)
FROM matched
WHERE m.id = matched.id;
