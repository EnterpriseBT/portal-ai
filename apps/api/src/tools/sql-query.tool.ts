import { z } from "zod";
import { tool } from "ai";
import {
  FUNCTION_LIBRARY,
  LIBRARY_FAMILIES,
  isLibraryFunction,
} from "@portalai/core/registries";
import { SQL_QUERY_JOB_TIMEOUT_MS } from "@portalai/core/constants";

import { CAPPED_RESULT_RULE } from "./capped-result-rule.util.js";

import { PortalSqlService } from "../services/portal-sql.service.js";
import { JobsService } from "../services/jobs.service.js";
import { ApiError } from "../services/http.service.js";
import { refusalEnvelope } from "./tool-error.util.js";
import {
  CostAcknowledgementService,
  computeSqlQuerySignature,
} from "../services/cost-acknowledgement.service.js";
import { awaitJobTerminal } from "../utils/await-job-terminal.util.js";
import { JobEventsService } from "../services/job-events.service.js";
import { queuedOrFalse } from "./queued-job.util.js";
import {
  ApiCode,
  ApiCodeDefaultRecommendation,
} from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import { Tool } from "../types/tools.js";
import { resolveResultSink } from "./result-sink.js";
import { environment } from "../environment.js";
import {
  FUNCTION_LOOKUP_TOOL,
  NOT_A_WINDOW_FUNCTION,
  WRONG_ARGUMENT_TYPES,
} from "../services/portal-sql-parse.util.js";

/**
 * #1370: the platform's SQL functions, one line per family, names only,
 * generated from the registry so the description can't drift from what's
 * installed. Signatures come from `function_lookup`, which is `sql_query`'s
 * declared companion.
 */
/**
 * #1370: the gate's and Postgres's function refusals name no tool, since
 * they also reach people and tools without `function_lookup`. `sql_query`
 * declares it as a companion, so its refusals send the agent there.
 */
const LOOKUP_REASONS = new Set([
  "unknown_function",
  "wrong_arity",
  "non_literal_argument",
  WRONG_ARGUMENT_TYPES,
  NOT_A_WINDOW_FUNCTION,
]);

export function withFunctionLookup(err: unknown): unknown {
  if (!(err instanceof ApiError) || (err.status ?? 500) >= 500) return err;
  const reason = err.details?.reason;
  if (typeof reason !== "string" || !LOOKUP_REASONS.has(reason)) return err;
  const details = { ...err.details, lookupTool: FUNCTION_LOOKUP_TOOL };
  const sentence = /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;
  const pointer =
    reason === "unknown_function"
      ? `Call \`${FUNCTION_LOOKUP_TOOL}\` to find a function that does this.`
      : `Call \`${FUNCTION_LOOKUP_TOOL}\` for its arguments and an example.`;
  const message = `${sentence} ${pointer}`;
  // ApiError reads its fourth argument as options only with a recommendation.
  return new ApiError(
    err.status ?? 400,
    err.code,
    message,
    err.recommendation
      ? { recommendation: err.recommendation, details }
      : details
  );
}

export const PLATFORM_FUNCTION_LINES = LIBRARY_FAMILIES.map((family) => {
  const names = FUNCTION_LIBRARY.filter(
    (e) =>
      isLibraryFunction(e) &&
      e.implementation === "platform" &&
      e.family === family
  ).map((e) => e.name);
  return names.length > 0 ? `${family}: ${names.join(", ")}` : null;
}).filter((line): line is string => line !== null);

const logger = createLogger({ module: "sql-query-tool" });

const InputSchema = z.object({
  sql: z.string().describe("The SQL query to execute"),
  acknowledgeCost: z
    .boolean()
    .optional()
    .describe(
      "Confirms a background run. A query too slow or expensive to run inline is " +
        "first rejected with `SQL_QUERY_COST_NOT_ACKNOWLEDGED`: tell the user it'll " +
        "run in the background and end your turn, then retry with `true` after they " +
        "reply. Set on a first attempt or in the same turn as the rejection, it is " +
        "rejected. The result arrives as the same handle envelope."
    ),
});

export class SqlQueryTool extends Tool<typeof InputSchema> {
  slug = "sql_query";
  name = "SQL Query Tool";
  description =
    "Run a SQL query and return the results to the user. Small results come back inline; larger ones return `{queryHandle, rowCount, schema, samplePeek}` and the rows stream to the UI without entering your context; the table pages through them and says when it can't reach the last row. " +
    CAPPED_RESULT_RULE +
    " Columns read directly from a number column carry its unit (`schema[].unit`, inline `numberColumns`); computed ones don't, except a function that keeps an argument's unit (ROUND, PMT, MAX; PER_UNIT gives a rate)." +
    " **Do not add a LIMIT**: pass the user's query through unbounded. `samplePeek` is for your own reasoning, not a sample for the user. Use aggregations (COUNT, AVG, GROUP BY) only when the user asked a summary question. A long or expensive query runs as a background job once the user confirms (`acknowledgeCost`)." +
    ` Besides PostgreSQL's own, these functions work by name: ${PLATFORM_FUNCTION_LINES.join("; ")}. Call \`${FUNCTION_LOOKUP_TOOL}\` for a function's arguments, an example and when it returns NULL.` +
    " A period function takes its set key quoted, from the org's calendar (built in: fiscal_year, calendar_year, calendar_quarter, calendar_month): `PERIOD_OF(closed_on, 'calendar_quarter')`.";

  get schema() {
    return InputSchema;
  }

  /**
   * @param stationId       station scope for the query's temp views
   * @param organizationId  org scope embedded in the views' WHERE
   * @param userId          enqueuer of the escalated job; omit for
   *                        non-portal callers (tests/scripts)
   * @param portalId        portal whose cost-ack flow gates escalation;
   *                        omit for non-portal callers
   *
   * Job-tier escalation (#130 E1b) is wired only when BOTH `userId` and
   * `portalId` are supplied (production always supplies them). Without
   * them the tool runs the synchronous-only path — today's behavior — so
   * tests and scratch scripts need no portal context.
   */
  build(
    stationId: string,
    organizationId: string,
    userId: string,
    portalId?: string
  ) {
    // #599: the session is per-user view-scoped, so `userId` is required.
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input, options) => {
        try {
          return await this.execute(input, options, {
            stationId,
            organizationId,
            userId,
            portalId,
          });
        } catch (err) {
          // #1426: a refusal (the SQL gate's, a Postgres error mapped to a
          // 400, the cost gate's) is a result the agent can act on. Thrown,
          // it was stored as the generic "The tool failed while running."
          // Anything else is still the server's failure.
          const pointed = withFunctionLookup(err);
          const refusal = refusalEnvelope(pointed);
          if (refusal) return refusal;
          throw pointed;
        }
      },
    });
  }

  private async execute(
    input: unknown,
    options: unknown,
    ctx: {
      stationId: string;
      organizationId: string;
      userId: string;
      portalId?: string;
    }
  ) {
    const { stationId, organizationId, userId, portalId } = ctx;
    // Job-tier escalation additionally needs a portal context.
    const escalationEnabled = portalId != null;
    const { sql, acknowledgeCost } = this.validate(input);
    const abortSignal = (options as { abortSignal?: AbortSignal } | undefined)
      ?.abortSignal;

    // ── Escalation: retry-with-ack path. The user confirmed the
    //    async job; validate the acknowledgement against the recorded
    //    rejection, then enqueue the job and await its handle envelope.
    if (acknowledgeCost === true) {
      if (!escalationEnabled) {
        throw new ApiError(
          400,
          ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID,
          "Cost acknowledgement is not available in this context.",
          {
            recommendation:
              ApiCodeDefaultRecommendation[
                ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID
              ],
          }
        );
      }
      const signature = computeSqlQuerySignature({ sql, stationId });
      const ack = await CostAcknowledgementService.validate(
        portalId,
        signature
      );
      if (!ack.ok) {
        const message =
          ack.reason === "missing"
            ? "No prior escalation on file for this query. Call without acknowledgeCost first so the cost is surfaced to the user."
            : "User has not replied since the escalation. Wait for their next message before retrying with acknowledgeCost: true.";
        throw new ApiError(
          400,
          ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID,
          message,
          {
            recommendation:
              ApiCodeDefaultRecommendation[
                ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID
              ],
            details: { reason: ack.reason },
          }
        );
      }
      return await this.runAsJob({
        sql,
        stationId,
        organizationId,
        userId,
        abortSignal,
      });
    }

    // ── Escalation: predictive EXPLAIN trigger (spec D8a, hybrid).
    //    EXPLAIN the validated query (non-executing); if PG's estimated
    //    plan cost crosses the threshold, escalate up front — no wasted
    //    synchronous attempt. A refusal is final (#1426): the sync path
    //    would refuse the same query. A timeout or a server failure
    //    degrades to the sync path (the 30s backstop below still protects
    //    us).
    if (escalationEnabled) {
      const estimate = await PortalSqlService.explainSqlQuery({
        sql,
        stationId,
        organizationId,
        userId,
      }).catch((err) => {
        if (refusalEnvelope(err) && !isPortalSqlTimeout(err)) throw err;
        logger.info(
          { stationId, err },
          "sql_query EXPLAIN probe failed; falling back to sync path"
        );
        return null;
      });
      if (
        estimate &&
        estimate.totalCost >= environment.SQL_QUERY_JOB_COST_THRESHOLD
      ) {
        logger.info(
          {
            stationId,
            totalCost: estimate.totalCost,
            estimatedRows: estimate.estimatedRows,
            threshold: environment.SQL_QUERY_JOB_COST_THRESHOLD,
          },
          "sql_query escalating to job tier (EXPLAIN cost over threshold)"
        );
        return await this.rejectForCostAck({
          sql,
          stationId,
          portalId,
          estimate,
        });
      }
    }

    // ── Synchronous path (today's behavior) with the timeout backstop.
    try {
      // Inline-vs-handle is the shared output-sink decision (#164): small
      // results return inline, larger ones stage a cursor-backed SQL
      // handle (`{ type: "data-table", ...envelope }`) so the rows never
      // thread through the agent's context. Either way the user sees all.
      return await resolveResultSink(
        { kind: "rows", onLarge: "handle" },
        { sql },
        { stationId, organizationId, userId }
      );
    } catch (err) {
      // Backstop (spec D8a): the predictive EXPLAIN under-estimated and
      // the query hit the 30s synchronous statement_timeout. Escalate
      // it to the job tier through the same cost-ack gate.
      if (escalationEnabled && isPortalSqlTimeout(err)) {
        logger.info(
          { stationId },
          "sql_query escalating to job tier (30s timeout backstop)"
        );
        return await this.rejectForCostAck({ sql, stationId, portalId });
      }
      throw err;
    }
  }

  /**
   * Record the escalation and reject with `SQL_QUERY_COST_NOT_ACKNOWLEDGED`,
   * stashing a pending acknowledgement keyed by `(portalId, query)`. The
   * agent surfaces the cost; the retry with `acknowledgeCost: true` only
   * passes once the user has sent a new message (server-knowable consent).
   */
  private async rejectForCostAck(opts: {
    sql: string;
    stationId: string;
    portalId: string;
    estimate?: { totalCost: number; estimatedRows: number };
  }): Promise<never> {
    const signature = computeSqlQuerySignature({
      sql: opts.sql,
      stationId: opts.stationId,
    });
    await CostAcknowledgementService.recordRejection(
      opts.portalId,
      signature,
      Date.now()
    );
    throw new ApiError(
      400,
      ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED,
      "This query is too long/expensive to run inline; it must run as a background job. Tell the user it'll run in the background, then retry with acknowledgeCost: true AFTER they reply.",
      {
        recommendation:
          ApiCodeDefaultRecommendation[ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED],
        ...(opts.estimate
          ? {
              details: {
                estimatedCost: opts.estimate.totalCost,
                estimatedRows: opts.estimate.estimatedRows,
              },
            }
          : {}),
      }
    );
  }

  /**
   * Enqueue the `sql_query` job (E1a's 120s off-thread processor), await
   * its terminal envelope, and hand the staged handle back exactly like
   * the synchronous handle path. Read-only: no lock.
   */
  private async runAsJob(opts: {
    sql: string;
    stationId: string;
    organizationId: string;
    userId: string;
    abortSignal?: AbortSignal;
  }): Promise<Record<string, unknown>> {
    const job = await JobsService.create(opts.userId, {
      organizationId: opts.organizationId,
      type: "sql_query",
      metadata: {
        sql: opts.sql,
        stationId: opts.stationId,
        organizationId: opts.organizationId,
        userId: opts.userId,
      },
    });

    logger.info(
      { jobId: job.id, stationId: opts.stationId },
      "sql_query escalated job enqueued; awaiting terminal"
    );

    // #1459: a query over its organization's query limit waits its turn.
    const queued = await queuedOrFalse(
      () => JobEventsService.atOrgCap(opts.organizationId, "sql_query", job.id),
      { jobId: job.id, tool: "sql_query" }
    );

    const outcome = await awaitJobTerminal(job.id, {
      signal: opts.abortSignal,
      deadlineMs: SQL_QUERY_JOB_AWAIT_DEADLINE_MS,
    });

    if (outcome.timedOut) {
      // Nothing reads the job's result once the turn has moved on, so the
      // job is cancelled rather than left to run unseen.
      await JobsService.cancel(job.id).catch((err: unknown) =>
        logger.warn({ jobId: job.id, err }, "Couldn't cancel a timed-out query")
      );
      const started = outcome.status !== "pending";
      const minutes = SQL_QUERY_JOB_AWAIT_DEADLINE_MS / 60_000;
      throw new ApiError(
        409,
        ApiCode.SQL_QUERY_JOB_TIMED_OUT,
        started
          ? `The query didn't finish within ${minutes} minutes, so it was cancelled.`
          : `Queued: the organization's other queries were still running, and this one didn't start within ${minutes} minutes, so it was cancelled.`,
        {
          recommendation:
            ApiCodeDefaultRecommendation[ApiCode.SQL_QUERY_JOB_TIMED_OUT],
          details: { jobId: job.id, queued, started },
        }
      );
    }

    if (outcome.status === "completed") {
      // The processor's terminal payload is the handle envelope; tag it
      // with `type: "data-table"` and its pipeline (#349), to match the
      // synchronous handle path. #1038: without the pipeline the stored
      // table had nothing to re-run and wasn't kept.
      return {
        type: "data-table",
        ...(outcome.result ?? {}),
        pipeline: {
          sql: opts.sql,
          stationId: opts.stationId,
          organizationId: opts.organizationId,
        },
      };
    }
    if (outcome.status === "cancelled") {
      throw new ApiError(
        409,
        ApiCode.SQL_QUERY_JOB_CANCELLED,
        "The query was cancelled before it finished.",
        {
          recommendation:
            ApiCodeDefaultRecommendation[ApiCode.SQL_QUERY_JOB_CANCELLED],
        }
      );
    }
    throw new ApiError(
      400,
      ApiCode.SQL_QUERY_JOB_FAILED,
      outcome.error ?? "The query job failed.",
      {
        recommendation:
          ApiCodeDefaultRecommendation[ApiCode.SQL_QUERY_JOB_FAILED],
        details: { jobId: job.id, error: outcome.error },
      }
    );
  }
}

/**
 * How long an agent turn waits for an escalated query (#1459): the query's
 * own `SQL_QUERY_JOB_TIMEOUT_MS` (120s) plus a minute for queue time behind
 * the organization's other queries, so 3 minutes.
 */
const SQL_QUERY_QUEUE_ALLOWANCE_MS = 60_000;
const SQL_QUERY_JOB_AWAIT_DEADLINE_MS =
  SQL_QUERY_JOB_TIMEOUT_MS + SQL_QUERY_QUEUE_ALLOWANCE_MS;

/** True when an error is the portal SQL 30s `statement_timeout` (the
 *  synchronous ceiling). Used to trigger the job-tier backstop. */
function isPortalSqlTimeout(err: unknown): boolean {
  return err instanceof ApiError && err.code === ApiCode.PORTAL_SQL_TIMEOUT;
}
