import { sql } from "drizzle-orm";

import { db } from "../../db/client.js";
import { DbService } from "../../services/db.service.js";
import { createLogger } from "../../utils/logger.util.js";

const logger = createLogger({ module: "compute-cancel-watchdog" });

export interface CancelWatchdog {
  /** The backend running the statement to stop; nothing is cancelled before. */
  setPid(pid: number): void;
  /** True once the watchdog saw the cancel and signalled the backend. */
  fired(): boolean;
  /** Stop watching. Call as soon as the statement ends: the backend goes back
   *  to the pool, and a late cancel must not reach whoever uses it next. */
  stop(): void;
}

/**
 * #1417: a whole-source transform's compute is one statement that can run
 * for minutes, so the processor's between-pages cancel check can't see a
 * cancel during it. This reads the job row every `intervalMs` and, once it's
 * `cancelled` (`JobsService.cancel` writes it before anything else), cancels
 * the statement's backend with `pg_cancel_backend`. Reading the row rather
 * than the queue: a cancel removes the queue entry, so the row is the record.
 */
export function startCancelWatchdog(
  jobId: string,
  intervalMs: number
): CancelWatchdog {
  let pid: number | null = null;
  let fired = false;
  let checking = false;
  const timer = setInterval(() => {
    if (fired || checking || pid === null) return;
    checking = true;
    void (async () => {
      try {
        const row = await DbService.repository.jobs.findById(jobId);
        if (row?.status !== "cancelled" || pid === null) return;
        fired = true;
        await db.execute(sql`SELECT pg_cancel_backend(${pid})`);
        logger.info({ jobId, pid }, "Cancelled a bulk transform's compute");
      } catch (err) {
        logger.warn({ jobId, err }, "Compute cancel watchdog check failed");
      } finally {
        checking = false;
      }
    })();
  }, intervalMs);
  timer.unref?.();
  return {
    setPid: (p) => {
      pid = p;
    },
    fired: () => fired,
    stop: () => {
      pid = null;
      clearInterval(timer);
    },
  };
}
