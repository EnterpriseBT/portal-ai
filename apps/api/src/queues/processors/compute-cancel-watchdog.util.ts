import { sql } from "drizzle-orm";

import { db } from "../../db/client.js";
import { DbService } from "../../services/db.service.js";
import { computeApplicationName } from "../../utils/bulk-transform-compute.util.js";
import { createLogger } from "../../utils/logger.util.js";

const logger = createLogger({ module: "compute-cancel-watchdog" });

export interface CancelWatchdog {
  /** The backend running the statement to stop, or null once it's done;
   *  nothing is cancelled without one. */
  setPid(pid: number | null): void;
  /** True once the watchdog saw the cancel and signalled the backend. */
  fired(): boolean;
  /** Stop watching. */
  stop(): void;
}

/**
 * #1417: whether the user cancelled the job. `JobsService.cancel` writes
 * `cancelled` to the row; it can't remove a BullMQ job that is running, so
 * the queue's state never shows it. An unreadable or missing row is not a
 * cancel: the next page checks again.
 */
export async function isJobCancelled(jobId: string): Promise<boolean> {
  try {
    const row = await DbService.repository.jobs.findById(jobId);
    return row?.status === "cancelled";
  } catch (err) {
    logger.warn({ jobId, err }, "Could not read the job row for a cancel");
    return false;
  }
}

/**
 * #1417: a whole-source transform's compute is one statement that can run
 * for minutes, so a per-page cancel check can't see a cancel during it. This
 * reads the job row every `intervalMs` and, once it's `cancelled`, cancels
 * the compute's backend.
 *
 * The signal goes only to a backend that still carries the job's
 * `application_name`, which the compute transaction sets with `SET LOCAL`,
 * so it ends with the transaction. The check and the signal are one
 * statement: a pooled connection the compute has given back runs other work
 * under another name, and is never signalled.
 */
export function startCancelWatchdog(
  jobId: string,
  intervalMs: number
): CancelWatchdog {
  let pid: number | null = null;
  let fired = false;
  let checking = false;
  const tag = computeApplicationName(jobId);
  const timer = setInterval(() => {
    if (fired || checking || pid === null) return;
    checking = true;
    void (async () => {
      try {
        if (!(await isJobCancelled(jobId))) return;
        const target = pid;
        if (target === null) return;
        // Set first: the compute can fail with the cancel before this
        // statement returns, and must see it was the watchdog's.
        fired = true;
        const rows = (await db.execute(
          sql`SELECT pg_cancel_backend(pid) AS signalled
                FROM pg_stat_activity
               WHERE pid = ${target} AND application_name = ${tag}`
        )) as unknown as Array<{ signalled: boolean }>;
        // Not yet tagged (the compute's first statements): try again next tick.
        if (!rows[0]?.signalled) fired = false;
        else {
          logger.info(
            { jobId, pid: target },
            "Cancelled a bulk transform's compute"
          );
        }
      } catch (err) {
        fired = false;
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
