/**
 * Portal Service — orchestrates portal lifecycle.
 *
 * Responsibilities:
 *  - Creating portals
 *  - Persisting portal messages (full ModelMessage[] representation)
 *  - Running the Claude agentic streaming loop and fanning out SSE events
 *  - Reconstructing full ModelMessage[] history for multi-turn continuity
 */

import { stepCountIs, type ModelMessage, type UserModelMessage } from "ai";

import type {
  DeltaEvent,
  ToolCallEvent,
  ToolCallEndEvent,
  ToolResultEvent,
  DoneEvent,
  TurnCancelledEvent,
  TurnCancelledBlockContent,
  PinnedBlockEntry,
  InitialMessageOutcome,
} from "@portalai/core/contracts";
import {
  HelpBlockContentSchema,
  InvitationBlockContentSchema,
  MUTATION_ITEM_CAP,
  MutationToolResultSchema,
  TURN_CANCELLED_BLOCK_TYPE,
} from "@portalai/core/contracts";
import {
  ALL_TOOL_CAPABILITIES,
  AiModelAttributionSchema,
  toModelAttribution,
  type AiModelAttribution,
} from "@portalai/core/registries";
import { isValidIanaTimeZone } from "@portalai/core/utils";
import type { BulkTransformTargetWrites } from "@portalai/core/models";
import { eq, and } from "drizzle-orm";

import { AiService } from "./ai.service.js";
import { AiModelSelectionService } from "./ai-model-selection.service.js";
import {
  PortalTurnGuardService,
  TURN_SUPERSEDED_REASON,
} from "./portal-turn-guard.service.js";
import { geocodingTools } from "../utils/geocoding-tools.util.js";
import { AnalyticsService } from "./analytics.service.js";
import type { EntitySchema } from "./analytics.service.js";
import { scopeEntityGroupsToEntities } from "../utils/entity-group-scope.util.js";
import {
  PortalSqlService,
  userPrincipal,
  stationScope,
} from "./portal-sql.service.js";
import { StationAttachmentService } from "./station-attachment.service.js";
import { SeatService } from "./seat.service.js";
import { DissolvePrecomputeService } from "./dissolve-precompute.service.js";
import { EntitlementService } from "./entitlement.service.js";
import { ToolService } from "./tools.service.js";
import { DbService } from "./db.service.js";
import { OrganizationTimeZoneService } from "./organization-time-zone.service.js";
import { AgentTurnCeilingService } from "./agent-turn-ceiling.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import {
  buildSystemPrompt,
  type StationContext,
} from "../prompts/system.prompt.js";
import {
  resolveCapabilities,
  resolveEntityCapabilities,
  resolveStationCapabilities,
} from "../utils/resolve-capabilities.util.js";
import { getRedisClient } from "../utils/redis.util.js";
import { stationInstancesRepo } from "../db/repositories/station-instances.repository.js";
import { stationViewsRepo } from "../db/repositories/station-views.repository.js";
import { connectorInstancesRepo } from "../db/repositories/connector-instances.repository.js";
import { connectorDefinitionsRepo } from "../db/repositories/connector-definitions.repository.js";
import type {
  CallerIdentity,
  ConnectorInstanceContext,
} from "../prompts/system.prompt.js";
import { SseUtil } from "../utils/sse.util.js";
import { SystemUtilities } from "../utils/system.util.js";
import { createLogger } from "../utils/logger.util.js";
import { stripNulDeep } from "../utils/nul-character.util.js";
import { sqlStateText } from "../utils/job-error-text.util.js";
import type { PortalSelect, PortalMessageSelect } from "../db/schema/zod.js";
import { portalResults } from "../db/schema/index.js";
import { toModelView } from "./model-output.util.js";
import {
  describeStoredResult,
  isStoredResultSummary,
  RESULT_BLOCK_TYPES,
  stripStoredMessage,
  toStoredBlockContent,
  toStoredToolResult,
} from "./stored-result.util.js";

const logger = createLogger({ module: "portal-service" });

/**
 * #1422: a label in the report, which the model reads as the platform's note
 * and the chat renders as markdown. JSON quoting keeps its text a name for the
 * model; the code span keeps markdown from dropping the escapes or making a
 * link of it, so the chat shows what the model reads. The fence is longer than
 * any backtick run in the label (CommonMark), and a JSON string never starts
 * or ends with a backtick, so it needs no padding.
 */
function quotedLabel(label: string): string {
  const quoted = JSON.stringify(label);
  const longestRun = Math.max(
    0,
    ...(quoted.match(/`+/g) ?? []).map((run) => run.length)
  );
  const fence = "`".repeat(longestRun + 1);
  return `${fence}${quoted}${fence}`;
}

/** #1441: a target filled by a column reads its unmatched keys, not added
 *  records, since it never adds one. */
function targetWritesCount(w: BulkTransformTargetWrites): string {
  const label = quotedLabel(w.targetLabel);
  if (w.matchedBy !== "column") {
    return `${label}: ${w.recordsFilled} filled, ${w.recordsAdded} added`;
  }
  const unmatched = w.keysUnmatched ?? 0;
  return unmatched > 0
    ? `${label}: ${w.recordsFilled} filled, ${unmatched} ${unmatched === 1 ? "key" : "keys"} matched no record`
    : `${label}: ${w.recordsFilled} filled`;
}

/**
 * #1422: a bulk transform's job report names each target's filled and added
 * counts when any target was matched by key, so neither the user nor the
 * model replaying the report reads an added record as a match. A cancelled or
 * failed job keeps the batches it wrote, so its report names them too. A job
 * that wrote only its source entity keeps the plain report. A label is
 * user-authored, and the report is replayed as the platform's note (#1423),
 * so it's quoted as data.
 */
function targetWritesReport(
  writesByTarget: BulkTransformTargetWrites[] | undefined
): string[] {
  if (
    !writesByTarget?.some(
      (w) => w.matchedBy === "key" || w.matchedBy === "column"
    )
  ) {
    return [];
  }
  const lines = [`${writesByTarget.map(targetWritesCount).join("; ")}.`];
  if (writesByTarget.some((w) => w.matchedBy === "key" && w.recordsAdded > 0)) {
    lines.push(
      "Added records are new records on that entity; they matched no existing record."
    );
  }
  // #1441: the keys are the user's data, quoted like a label so text in
  // one reads as a value.
  const sample = writesByTarget.flatMap((w) =>
    w.matchedBy === "column" && (w.keysUnmatched ?? 0) > 0
      ? (w.sampleUnmatchedKeys ?? [])
      : []
  );
  if (sample.length > 0) {
    lines.push(
      `Unmatched keys include: ${sample.map(quotedLabel).join(", ")}.`
    );
  }
  return lines;
}

/** #1489: failures whose message names the record, so each reads differently
 *  for one reason. */
const PER_RECORD_FAILURE_CODES: ReadonlySet<string> = new Set([
  ApiCode.BULK_TRANSFORM_KEY_MISSING,
  ApiCode.BULK_TRANSFORM_KEY_INVALID,
]);
/** #1489: at most this many reasons are given in a report. */
const REPORT_REASONS_LIMIT = 3;
/** #1489: a reason longer than this is cut. */
const REPORT_REASON_LENGTH = 200;

/** #1489: PostGIS's refusal of a shape, whose only variable is a type name. */
const UNSUPPORTED_SHAPE =
  /^XX000: lwgeom_to_geojson: '[A-Za-z]{1,40}' geometry type not supported$/;

/** #1489: what the model reads when a reason was held back from it. */
const REASON_HELD_BACK =
  "The full message quotes the user's data, so only the user sees it, in the report and its failures table.";

/** One failure of a job's result, as its report reads it. */
interface ReportFailure {
  sourceRecordId?: string;
  error: Record<string, unknown>;
}

const failureCode = ({ error }: ReportFailure): string =>
  typeof error.code === "string" ? error.code : "ERROR";

const failureMessage = ({ error }: ReportFailure): string =>
  typeof error.message === "string" ? error.message : "";

/** #1489: a failure's reason as the user reads it. */
function userReason(failure: ReportFailure): string {
  // Postgres's SQLSTATE means nothing to the user.
  return (
    failureMessage(failure).replace(/^[0-9A-Z]{5}: /, "") ||
    failureCode(failure)
  );
}

/**
 * #1489: a failure's reason as the model reads it. A database or a tool's
 * message can quote a cell, and the model obeyed an instruction in one however
 * it was quoted: asked only "did that work?", it overwrote every record. So
 * only text the platform wrote passes, and anything else is named by its kind.
 * A key failure counts as the platform's only with the record id the processor
 * sets on one, so a tool's failure can't pass by using the same code.
 */
function modelReason(failure: ReportFailure): string {
  const code = failureCode(failure);
  const message = failureMessage(failure);
  const isKeyFailure =
    PER_RECORD_FAILURE_CODES.has(code) && failure.sourceRecordId !== undefined;
  if (isKeyFailure || UNSUPPORTED_SHAPE.test(message)) {
    return userReason(failure);
  }
  const sqlState = /^([0-9A-Z]{5}): /.exec(message)?.[1];
  if (code === "BULK_TRANSFORM_TARGET_UPSERT_FAILED" && sqlState) {
    return sqlStateText(sqlState);
  }
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : "ERROR";
}

/**
 * #1489: why records failed, for the job's report. Each distinct message is
 * a reason, since every failed write shares one code whatever its target or
 * cause; a key failure gives one example. Each is quoted as data, like a
 * label, and cut to a length. `omitted` failures were left out of the job's
 * result, so how many reasons they add isn't known.
 */
function failureReasons(
  failures: ReadonlyArray<ReportFailure> | undefined,
  omitted: number,
  reasonFor: (failure: ReportFailure) => string
): string[] {
  const byKind = new Map<string, string>();
  for (const failure of failures ?? []) {
    const code = failureCode(failure);
    const message = reasonFor(failure);
    const kind = PER_RECORD_FAILURE_CODES.has(code) ? code : message;
    if (byKind.has(kind)) continue;
    byKind.set(
      kind,
      quotedLabel(
        message.length > REPORT_REASON_LENGTH
          ? `${message.slice(0, REPORT_REASON_LENGTH)}…`
          : message
      )
    );
  }
  if (byKind.size === 0) return [];
  const reasons = [...byKind.values()].slice(0, REPORT_REASONS_LIMIT);
  const more = byKind.size - reasons.length;
  return [
    `${reasons.length === 1 ? "Reason" : "Reasons"}: ${reasons.join("; ")}` +
      `${more > 0 ? ` (and ${omitted > 0 ? "at least " : ""}${more} more)` : ""}.`,
  ];
}

/**
 * #1489: a failed job's outcome. A record counts as written only when every
 * target took it, so with several targets some may hold records this count
 * leaves out, and the sentence says so rather than reading as "nothing
 * changed". An error that threw left no counts to give.
 */
function failedOutcome(terminal: {
  recordsProcessed: number;
  recordsSucceeded?: number;
  writesByTarget?: BulkTransformTargetWrites[];
  errorMessage?: string;
}): string {
  if (terminal.errorMessage) {
    return `Failed: ${terminal.errorMessage.replace(/\.$/, "")}.`;
  }
  const { recordsProcessed: processed } = terminal;
  if (processed === 0) return "Failed: the job did not complete.";
  const records = processed === 1 ? "record" : "records";
  const where =
    (terminal.writesByTarget?.length ?? 0) > 1 ? " to every target" : "";
  return `Failed: ${terminal.recordsSucceeded ?? 0} of ${processed} ${records} written${where}.`;
}

/**
 * #1489: says a failed job's counted writes were saved. Beside "0 of 3
 * records written to every target" the model took the counts as rolled back,
 * and told the user nothing was written. It claims only the counted records,
 * since a target that took some writes can have refused others.
 */
function keptWrites(
  writesByTarget: BulkTransformTargetWrites[] | undefined
): string[] {
  const targets = writesByTarget ?? [];
  const kept = targets.filter((w) => w.recordsFilled + w.recordsAdded > 0);
  if (targets.length < 2 || kept.length === 0) return [];
  const names = kept.map((w) => quotedLabel(w.targetLabel)).join(", ");
  return [
    `Each target is written separately, so the records counted as filled or added on ${names} were saved.`,
  ];
}

/**
 * #805: an assistant message's blocks without U+0000, which the jsonb
 * `blocks` column can't store. Model text or a custom tool's result can carry
 * one; it's model output, so there's no caller to refuse it back to, and the
 * turn would otherwise fail to save. Logs the count, never the text.
 */
function storableBlocks<T>(blocks: T[], portalId: string): T[] {
  const { value, stripped } = stripNulDeep(blocks);
  if (stripped > 0) {
    logger.warn(
      { portalId, stripped },
      "Stripped U+0000 from an assistant message before persisting it"
    );
  }
  return value;
}

/** Redis Pub/Sub channel prefix for portal-level events (#85 Phase 2). */
export const PORTAL_EVENTS_CHANNEL_PREFIX = "portal:events:";

/**
 * #1244: the abort reason a cancelled turn's signal carries. Any other
 * reason (the turn's time limit, a `TimeoutError`) ends the turn as a
 * failure, not a cancel.
 */
export const TURN_CANCELLED_REASON = "cancelled";

/**
 * #1244: what a turn that ran past its time limit saves after the steps it
 * completed. Plain text, so it renders, replays and reads in history as is.
 */
export const TURN_TIME_LIMIT_TEXT =
  "This answer stopped because it ran past its 15-minute time limit. Anything shown above ran before it stopped.";

/**
 * #1244: how long a stopped turn waits for tools still running (most ignore
 * the abort signal and finish their write) before it saves. Inside the web's
 * 15 s wait for a cancel to settle.
 */
export const TOOL_SETTLE_TIMEOUT_MS = 10_000;

/** #1244: what a tool run ended with, recorded for a turn that stops. */
type ToolRunOutcome =
  | { ok: true; output: unknown }
  | { ok: false; error: unknown };

/**
 * #1244: wrap each tool's `execute` to record its run by tool-call id. The
 * SDK stops emitting chunks the moment a turn is aborted, but a tool that
 * was running still finishes (most ignore the signal): without the record a
 * write that landed was dropped from the saved answer as an orphan call.
 */
export function trackToolRuns<T extends Record<string, unknown>>(
  tools: T
): { tools: T; runs: Map<string, Promise<ToolRunOutcome>> } {
  const runs = new Map<string, Promise<ToolRunOutcome>>();
  const wrapped = Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const execute = (tool as { execute?: unknown } | null)?.execute;
      if (typeof execute !== "function") return [name, tool];
      return [
        name,
        {
          ...(tool as object),
          execute: (input: unknown, options: { toolCallId?: string }) => {
            const run = Promise.resolve(
              (execute as (i: unknown, o: unknown) => unknown).call(
                tool,
                input,
                options
              )
            );
            if (typeof options?.toolCallId === "string") {
              runs.set(
                options.toolCallId,
                run.then(
                  (output) => ({ ok: true as const, output }),
                  (error: unknown) => ({ ok: false as const, error })
                )
              );
            }
            return run;
          },
        },
      ];
    })
  );
  return { tools: wrapped as T, runs };
}

/**
 * #1423: what the model reads for a job's report. The report is stored as an
 * assistant message (`notifyJobTerminal`), but replayed as the assistant's
 * own words the model copies it ("Done — N records written") into later
 * turns, so it is replayed as a user note attributed to the platform.
 * #1489: the note names the job's status, so its outcome isn't left to the
 * wording of the text.
 */
export function jobReportHistoryText(
  jobReport: { jobId?: unknown; status?: unknown },
  text: string
): string {
  const { jobId, status } = jobReport;
  const facts = [
    ...(typeof jobId === "string" && jobId ? [`job ${jobId}`] : []),
    ...(status === "completed" || status === "failed" || status === "cancelled"
      ? [`status: ${status}`]
      : []),
  ];
  const about = facts.length > 0 ? ` — ${facts.join(", ")}` : "";
  return `[Job report from the platform, not written by you${about}] ${text}`;
}

/** At most this many failed records are listed in a report's history text. */
const FAILURES_HISTORY_LIMIT = 50;

/**
 * #1441: what the model reads of a job's failures table, appended to the
 * report. The table is the user's, and without it a typed "retry the failed
 * records" had nothing to scope by. Failures are grouped by code; one whose
 * record is known is listed by its id, since a retry after the user fixes a
 * key can't find the record by its old key.
 */
export function jobFailuresHistoryText(content: {
  failures?: unknown;
  sourceKeyColumn?: unknown;
}): string {
  const failures = Array.isArray(content.failures)
    ? (content.failures as Array<{
        sourceKey?: unknown;
        sourceRecordId?: unknown;
        error?: { code?: unknown };
      }>)
    : [];
  if (failures.length === 0) return "";
  const byCode = new Map<string, string[]>();
  failures.slice(0, FAILURES_HISTORY_LIMIT).forEach((f) => {
    const code = typeof f.error?.code === "string" ? f.error.code : "ERROR";
    const key = typeof f.sourceKey === "string" ? f.sourceKey : "";
    const entry =
      typeof f.sourceRecordId === "string"
        ? `entity_record_id ${f.sourceRecordId} (key ${JSON.stringify(key)})`
        : `key ${JSON.stringify(key)}`;
    byCode.set(code, [...(byCode.get(code) ?? []), entry]);
  });
  const groups = [...byCode].map(
    ([code, entries]) => `${code}: ${entries.join(", ")}`
  );
  const more =
    failures.length > FAILURES_HISTORY_LIMIT
      ? ` (and ${failures.length - FAILURES_HISTORY_LIMIT} more)`
      : "";
  const column =
    typeof content.sourceKeyColumn === "string"
      ? ` Keys are values of ${content.sourceKeyColumn}.`
      : "";
  return ` Failed records (${failures.length}): ${groups.join("; ")}${more}.${column}`;
}

/** #1244: what the model reads in place of a cancelled answer's notice. */
export const TURN_CANCELLED_HISTORY_TEXT =
  "(The user cancelled this answer before it finished.)";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type { StationContext };

export interface CreatePortalResult {
  portalId: string;
  stationContext: StationContext;
  /** #1079: set exactly when the create carried an initial message. */
  initialMessage?: InitialMessageOutcome;
}

export interface PortalWithMessages {
  portal: PortalSelect;
  messages: PortalMessageSelect[];
  /** Full Vercel AI SDK ModelMessage[] reconstructed from persisted blocks. */
  coreMessages: ModelMessage[];
  /** #1226: how many leading `coreMessages` the next turn resends unchanged
   *  (those built before the full-results window), for the cache marker. */
  readonly settledMessageCount: number;
  /** Present when `include` contains `"pinnedResults"`. */
  pinnedBlocks?: PinnedBlockEntry[];
}

// ---------------------------------------------------------------------------
// Stream chunk handlers
// ---------------------------------------------------------------------------

interface StreamContext {
  assistantBlocks: Record<string, unknown>[];
  sse: SseUtil;
  currentText: string;
  /**
   * #846: calls the SDK refused against the tool's schema, keyed by id. The
   * SDK flags the `tool-call` part `invalid` and puts the error object there;
   * the `tool-error` that follows carries only its message string.
   */
  invalidToolCalls: Map<string, unknown>;
}

/**
 * Tools whose result is a self-contained display block, and the schema that
 * block must parse as. The block is the whole answer: the help entries
 * (#1049) and an invitation with its own "Get invite link" button (#847).
 */
const SELF_CONTAINED_BLOCK_TOOLS: Record<
  string,
  { safeParse: (value: unknown) => { success: boolean } }
> = {
  platform_help: HelpBlockContentSchema,
  member_invite: InvitationBlockContentSchema,
  invitation_show: InvitationBlockContentSchema,
};

/**
 * A step whose tool calls all produced self-contained blocks ends the turn,
 * so the model gets no further step in which to restate them. Walks saw it
 * quote help entries back (#1049) and list the invitations it had just shown
 * (#847), despite the prompt. A step that also called another tool, or whose
 * call failed (a refusal, which the model should relay, or bad input it
 * should retry), carries on as usual.
 */
export function endsOnSelfContainedBlocks({
  steps,
}: {
  steps: ReadonlyArray<{
    toolCalls: ReadonlyArray<{ toolName: string }>;
    toolResults: ReadonlyArray<{ toolName: string; output: unknown }>;
  }>;
}): boolean {
  const last = steps[steps.length - 1];
  if (!last || last.toolCalls.length === 0) return false;
  return (
    last.toolResults.length === last.toolCalls.length &&
    last.toolResults.every(
      (r) =>
        SELF_CONTAINED_BLOCK_TOOLS[r.toolName]?.safeParse(r.output).success ===
        true
    )
  );
}

/** The steps a turn has run, as the SDK hands them to its hooks. */
type TurnSteps = ReadonlyArray<{
  toolCalls?: ReadonlyArray<{ toolName: string }>;
  toolResults: ReadonlyArray<{ toolName: string; output: unknown }>;
}>;

/** The display block a tool result draws, if any. Arrays included: a bare row
 *  array renders as a table, exactly as handleToolResult passes it. */
function displayOf(result: { toolName: string; output: unknown }) {
  if (result.output === null || typeof result.output !== "object") return null;
  return resolveDisplayBlock(
    result.toolName,
    result.output as Record<string, unknown>
  );
}

/**
 * #1489: whether a step started a bulk job. It asks for the progress card
 * the user sees, so the card and the turn's end can't disagree, and a new
 * bulk tool is covered by its result's shape. A refused start draws no card.
 */
function startedJob(step: TurnSteps[number]): boolean {
  return step.toolResults.some(
    (r) => displayOf(r)?.block.type === "bulk-job-progress"
  );
}

/**
 * #1489: a step that started a bulk job ends the turn. The tool returns
 * before the job runs, so nothing in the turn can know how it ends, yet with
 * another step the model said it had finished without failures, and wrote to
 * the record itself. The card and the job's report tell the user instead.
 *
 * A call beside it that drew no block (refused, failed or a plain value) is
 * hidden in the chat, so the model gets one closing step to explain it, in
 * which {@link gateTools} refuses every tool.
 */
export function endsOnStartedJob({ steps }: { steps: TurnSteps }): boolean {
  const last = steps[steps.length - 1];
  if (!last) return false;
  if (steps.slice(0, -1).some(startedJob)) return true;
  const calls = last.toolCalls?.length ?? last.toolResults.length;
  return (
    startedJob(last) &&
    last.toolResults.filter((r) => displayOf(r) !== null).length === calls
  );
}

/** #1489: one turn's flag, set when the step after a started job begins. */
export interface TurnToolGate {
  closed: boolean;
}

/**
 * #1489: wrap each tool so a closed gate refuses it without running it. The
 * SDK's own `toolChoice: "none"` isn't used: the Bedrock provider answers it
 * by dropping every tool result from the conversation, the refusal the
 * closing step has to explain included.
 */
export function gateTools<T extends Record<string, unknown>>(
  tools: T,
  gate: TurnToolGate
): T {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const execute = (tool as { execute?: unknown } | null)?.execute;
      if (typeof execute !== "function") return [name, tool];
      return [
        name,
        {
          ...(tool as object),
          execute: (input: unknown, options: unknown) =>
            gate.closed
              ? {
                  error:
                    "A background job has started, so no other tool can run in this turn.",
                  code: ApiCode.PORTAL_TURN_CLOSED_BY_JOB,
                }
              : (execute as (i: unknown, o: unknown) => unknown).call(
                  tool,
                  input,
                  options
                ),
        },
      ];
    })
  ) as T;
}

/** #1489: the closing step's only instruction about the step before it. */
export const STARTED_JOB_REMINDER =
  "A background job has started and its outcome isn't known yet. Don't say " +
  "it finished, succeeded or failed: the user follows it on its card, which " +
  "is already on screen. No tool can run now. In one or two sentences, " +
  "explain only the other results from that step, including any that were " +
  "refused or failed.";

/**
 * The reminder sent with the step after a result that
 * rendered a block (#1102). Walks saw the agent list the invitations or rows
 * it had just shown; Response Style alone didn't hold, so the rule is
 * repeated at the one step where a recap happens. It names the tools whose
 * results rendered (naming them doesn't depend on where the reminder sits),
 * keeps the answer to a question the
 * block holds ("Q3 revenue was $1.24M."), and, when the step ran other
 * tools, leaves their results to be explained or relayed as usual.
 */
export function renderedBlockReminder(
  renderedTools: readonly string[],
  stepHadOtherCalls: boolean
): string {
  const names = [...new Set(renderedTools)].map((t) => `\`${t}\``);
  const subject =
    names.length === 1
      ? `The result of ${names[0]} is`
      : `The results of ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are`;
  return (
    `${subject} already on screen as a block. Don't list or restate the ` +
    "block's rows or contents. If it answers the user's question, give " +
    "that answer in one sentence; otherwise reply with nothing, or with one " +
    "sentence the block doesn't show." +
    (stepHadOtherCalls
      ? " This covers only those results: explain or relay your other tool " +
        "results from that step as usual, including any that failed."
      : "")
  );
}

/**
 * The reminder for the step after a change card (#1156). A card already names
 * every object a write changed, what it changed on and what didn't change,
 * so a sentence about the change can only repeat it. The smoke walk saw
 * exactly that under {@link renderedBlockReminder}'s "one sentence the block
 * doesn't show" ("Both smoke-1156-b and smoke-1156-view-2 have been
 * deleted."), so this one quotes the restatements as what not to write.
 */
export function changeCardReminder(
  cardTools: readonly string[],
  stepHadOtherCalls: boolean
): string {
  const names = [...new Set(cardTools)].map((t) => `\`${t}\``);
  const subject =
    names.length === 1
      ? `The result of ${names[0]} is already on screen as a change card`
      : `The results of ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are already on screen as change cards`;
  return (
    `${subject}, naming everything that changed, what it changed on and ` +
    "what didn't change. Don't write a sentence that says what changed or " +
    'names those objects again: "Both A and B have been deleted." and ' +
    '"The group has been renamed to Analysts." only repeat the card. If the ' +
    "user asked for nothing more, reply with nothing. Write a sentence only " +
    "for what the card can't show, such as why something didn't change or a " +
    "next step the user needs." +
    (stepHadOtherCalls
      ? " This covers only those results: explain or relay your other tool " +
        "results from that step as usual, including any that failed."
      : "")
  );
}

/**
 * The reminder added to every step of a turn (#1102). The smoke walk saw
 * preambles between calls ("Let me peek at the data…", "Now charting
 * them:") after scalar results and rendered blocks alike, and in a turn's
 * first step ("Let me look up both the pending invitations…"), with
 * Response Style in the prompt; this repeats the rule with every step's
 * reminders. Explanation isn't forbidden, only moved after
 * the last call, and a step with no tool call (a clarifying question) is
 * untouched by it.
 */
export const NEXT_TOOL_REMINDER =
  "When you call a tool, call it with no text before it: no " +
  '"Let me…", "Now…" or note of what you found so far. Keep any ' +
  "explanation for your reply after your last tool call.";

/**
 * The reminder for every step of a turn whose history holds tool results from
 * earlier turns (#1071, moved by #1226). Replayed results used to carry the
 * mark themselves (`{ fromEarlierTurn: true, result }`), which made each one
 * differ from what its live step sent, so the turn after any tool call
 * rewrote that history at the cache-write price instead of reading it.
 * History now replays results byte for byte, and the mark is positional:
 * this reminder, sent after the history, and the system prompt's rule.
 */
export const EARLIER_RESULTS_REMINDER =
  "Tool results before the user's latest message come from earlier turns. " +
  "They were true when that turn ran, not necessarily now. To list, check " +
  "or act on something again, call the tool in this turn; never say a call " +
  "was made this turn unless you made it in this turn.";

/** Whether a step's history holds a tool result from an earlier turn: a tool
 *  message before the user's latest message. */
function hasEarlierToolResults(messages: readonly ModelMessage[]): boolean {
  let latestUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      latestUser = i;
      break;
    }
  }
  return messages
    .slice(0, Math.max(latestUser, 0))
    .some((m) => m.role === "tool");
}

/**
 * One step's reminders as the message sent after the step's history (#1226).
 * It goes last so the system prompt and every message before it stay
 * byte-identical from step to step, and keep their cache, while the
 * reminders change. The tag tells the model the text is the app's, not the
 * user's. It is sent for that step only and never stored.
 */
export function stepReminderMessage(
  reminders: readonly string[]
): UserModelMessage {
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: `<system-reminder>\n${reminders.join("\n\n")}\n</system-reminder>`,
      },
    ],
  };
}

/**
 * #1244: run `beforeStep` ahead of each step's own preparation, so a cancel
 * flag set while a step ran stops the turn before its next model call.
 */
export function cancellableStepPrep<A, R>(
  prep: (args: A) => R,
  beforeStep: () => Promise<void>
): (args: A) => Promise<R> {
  return async (args: A) => {
    await beforeStep();
    return prep(args);
  };
}

/**
 * The `prepareStep` for a portal turn (#1102): when results of the previous
 * step rendered display blocks (built-in or a custom tool's payload, both
 * via `resolveDisplayBlock`), that step gains {@link renderedBlockReminder}
 * naming those tools. The turn carries on, so a table can still be charted.
 * Every step, the first included, gets {@link NEXT_TOOL_REMINDER}. The
 * reminders follow the step's messages ({@link stepReminderMessage}).
 *
 * #1489: the step after a started bulk job closes `gate` and gets
 * {@link STARTED_JOB_REMINDER} in their place, since both invite what that
 * step must not do: answer from the job's card, or call another tool.
 */
export function narrationStepPrep(gate?: TurnToolGate) {
  return ({
    steps,
    messages,
  }: {
    steps: TurnSteps;
    messages: ModelMessage[];
  }): { messages: ModelMessage[] } => {
    const earlier = hasEarlierToolResults(messages);
    const withReminders = (reminders: string[]) => ({
      messages: [
        ...messages,
        stepReminderMessage(
          earlier ? [EARLIER_RESULTS_REMINDER, ...reminders] : reminders
        ),
      ],
    });
    const last = steps[steps.length - 1];
    if (!last) return withReminders([NEXT_TOOL_REMINDER]);
    if (steps.some(startedJob)) {
      if (gate) gate.closed = true;
      return withReminders([STARTED_JOB_REMINDER]);
    }
    // A failed call has no result, so count calls, not results.
    const calls = last.toolCalls?.length ?? last.toolResults.length;
    const shown = last.toolResults.flatMap((r) => {
      const display = displayOf(r);
      return display
        ? [
            {
              toolName: r.toolName,
              card: display.block.type === "mutation-result",
            },
          ]
        : [];
    });
    // #1156: change cards get their own reminder; other blocks keep theirs.
    const blocks = shown.filter((b) => !b.card).map((b) => b.toolName);
    const cards = shown.filter((b) => b.card).map((b) => b.toolName);
    // "Other" results are the ones that rendered nothing: each reminder
    // covers its own kind, so neither invites relaying the other's.
    const hadPlainResults = calls > shown.length;
    const reminders: string[] = [];
    if (blocks.length > 0) {
      reminders.push(renderedBlockReminder(blocks, hadPlainResults));
    }
    if (cards.length > 0) {
      reminders.push(changeCardReminder(cards, hadPlainResults));
    }
    reminders.push(NEXT_TOOL_REMINDER);
    return withReminders(reminders);
  };
}

/**
 * A tool call's input as an object, whatever the stream produced (#1049).
 * When the model emits invalid JSON for a tool's input, the SDK hands back
 * the raw text; stored and later replayed as a string, it makes the model API
 * refuse every later turn ("tool_use.input: Input should be an object"). A
 * string that parses to an object is used as that object; anything else is
 * `{}` (the call already failed, and its tool-result says why).
 */
export function asToolInput(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Not JSON: fall through to an empty input.
    }
  }
  return {};
}

/** Sent when the turn fails in our own handling rather than in the model
 *  call (#1172); fixed copy, like the AI service's. */
export const PORTAL_TURN_FAILED_MESSAGE =
  "Something went wrong while answering. Try again.";

function handleTextDelta(ctx: StreamContext, text: string): void {
  ctx.currentText += text;
  const event: DeltaEvent = { type: "delta", content: text };
  ctx.sse.send("delta", event);
}

/**
 * Handle a tool-call chunk: flush text, persist tool-call block, and open a
 * client-side activity step (#279).
 *
 * The `tool_call` event is the only signal the frontend has that a tool is
 * running: a tool turn's first delta is usually a one-line preamble, after
 * which the feed would sit frozen for the tool's whole duration.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handleToolCall(ctx: StreamContext, chunk: any): void {
  if (ctx.currentText) {
    ctx.assistantBlocks.push({ type: "text", content: ctx.currentText });
    ctx.currentText = "";
  }

  ctx.assistantBlocks.push({
    type: "tool-call",
    toolCallId: chunk.toolCallId,
    toolName: chunk.toolName,
    // AI SDK v6 renamed `args` → `input`. Always stored as an object (#1049).
    input: asToolInput(chunk.input ?? chunk.args),
  });

  const toolCallId = chunk.toolCallId as string | undefined;
  if (chunk.invalid === true && typeof toolCallId === "string") {
    ctx.invalidToolCalls.set(toolCallId, chunk.error);
  }
  // Without an id the client can't pair the close event — emitting anyway
  // would open a step that never closes, which is worse than no step.
  if (typeof toolCallId === "string" && toolCallId.length > 0) {
    const event: ToolCallEvent = {
      type: "tool_call",
      toolCallId,
      toolName: chunk.toolName as string,
    };
    ctx.sse.send("tool_call", event);
  }
}

/**
 * Handle a tool-result chunk: persist the raw tool-result block for
 * ModelMessage reconstruction, close the client's activity step (#279), then
 * detect display block types and emit SSE events + display blocks as needed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handleToolResult(ctx: StreamContext, chunk: any): void {
  const toolResult = chunk.output as Record<string, unknown>;
  const toolName = chunk.toolName as string;
  const toolCallId = chunk.toolCallId as string | undefined;

  // Persist tool-result part for ModelMessage[] reconstruction. #1038: a row
  // result keeps its shape (columns, count, query), never its rows.
  ctx.assistantBlocks.push({
    type: "tool-result",
    toolCallId,
    toolName,
    content: toStoredToolResult(toolResult),
  });

  // Close the step FIRST, and unconditionally — deliberately outside the
  // display-block branch below (#279). A scalar-result tool (hypothesis_test,
  // regression, the entity writers) emits no `tool_result` at all, so closing
  // inside that branch would leave its step open for the rest of the turn.
  if (typeof toolCallId === "string" && toolCallId.length > 0) {
    const endEvent: ToolCallEndEvent = {
      type: "tool_call_end",
      toolCallId,
      toolName,
    };
    ctx.sse.send("tool_call_end", endEvent);
  }

  const displayBlock = resolveDisplayBlock(toolName, toolResult);
  if (displayBlock) {
    const event: ToolResultEvent = {
      type: "tool_result",
      toolName,
      result: displayBlock.sseResult ?? toolResult,
    };
    ctx.sse.send("tool_result", event);
    // #1038: the live stream above carries the rows the reader may see now;
    // the stored block keeps only the recipe that re-reads them as its reader.
    const block = displayBlock.block;
    ctx.assistantBlocks.push(
      typeof block.type === "string" && RESULT_BLOCK_TYPES.has(block.type)
        ? { ...block, content: toStoredBlockContent(block.type, block.content) }
        : block
    );
  }
}

/** The zod issue messages somewhere down an error's `cause` chain, if any. */
function issueMessages(error: unknown): string[] {
  for (let e = error, depth = 0; e && depth < 5; depth++) {
    const issues = (e as { issues?: { message?: unknown }[] }).issues;
    if (Array.isArray(issues)) {
      return issues
        .map((i) => i.message)
        .filter((m): m is string => typeof m === "string");
    }
    e = (e as { cause?: unknown }).cause;
  }
  return [];
}

/**
 * Handle a tool-error chunk (#846): the AI SDK refused the call's input
 * against the tool's schema, or the tool threw. Close the client's activity
 * step and persist a typed tool-result in place of the missing one, so the
 * step doesn't hang for the rest of the turn and the call isn't stripped from
 * history as an orphan.
 *
 * A refusal keeps the schema's reasons (the SDK's own message embeds the whole
 * input). A thrown error's text is logged, never stored: it can carry raw DB
 * detail (#687), and history is readable by everyone in the session.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handleToolError(ctx: StreamContext, chunk: any): void {
  const toolName = chunk.toolName as string;
  const toolCallId = chunk.toolCallId as string | undefined;
  const error = chunk.error as unknown;

  // The refusal's error object is on the call's `tool-call` part; this
  // chunk's `error` is only its message (see StreamContext.invalidToolCalls).
  const invalidInput =
    typeof toolCallId === "string" && ctx.invalidToolCalls.has(toolCallId);
  const reasons = invalidInput
    ? issueMessages(ctx.invalidToolCalls.get(toolCallId))
    : [];
  if (!invalidInput) {
    logger.warn(
      {
        toolName,
        toolCallId,
        error,
      },
      "Tool threw during a portal turn"
    );
  }

  ctx.assistantBlocks.push({
    type: "tool-result",
    toolCallId,
    toolName,
    content: {
      error: invalidInput
        ? {
            code: ApiCode.TOOL_INPUT_INVALID,
            message:
              reasons.join("; ") ||
              "The tool input didn't match the tool's schema.",
          }
        : {
            code: ApiCode.TOOL_EXECUTION_FAILED,
            message: "The tool failed while running.",
          },
    },
  });

  if (typeof toolCallId === "string" && toolCallId.length > 0) {
    const endEvent: ToolCallEndEvent = {
      type: "tool_call_end",
      toolCallId,
      toolName,
    };
    ctx.sse.send("tool_call_end", endEvent);
  }
}

/**
 * Determine if a tool result should produce a display block for inline
 * rendering. Returns null for scalar/non-display results.
 *
 * Exported for unit testing.
 */
export function resolveDisplayBlock(
  toolName: string,
  toolResult: Record<string, unknown> | null
): {
  block: Record<string, unknown>;
  sseResult?: Record<string, unknown>;
} | null {
  const resultKind = ALL_TOOL_CAPABILITIES[toolName]?.resultKind;

  // Progress (async bulk job): content-carried `blockKind`, robust
  // regardless of the declared kind. The frontend mounts a live-data
  // widget against the job id (#85 Phase 2).
  if (
    toolResult != null &&
    toolResult.blockKind === "bulk-job-progress" &&
    typeof toolResult.blockContent === "object"
  ) {
    return {
      block: {
        type: "bulk-job-progress",
        content: toolResult.blockContent as Record<string, unknown>,
      },
    };
  }

  // D3 (#269). visualize_d3 is `resultKind: "d3"`, but on codegen failure it
  // falls back to a `type: "data-table"` result — so the d3 block only mints
  // when the result is actually tagged `d3`; the fallback falls through to the
  // data-table arm below (which also matches on `toolResult.type`).
  if (
    (resultKind === "d3" ||
      (resultKind === undefined && toolResult?.type === "d3")) &&
    toolResult?.type === "d3"
  ) {
    return {
      block: { type: "d3", content: toolResult },
      sseResult: toolResult ?? undefined,
    };
  }

  // Geo (#314). visualize_map is `resultKind: "geo"`; the `resultKind ===
  // undefined` fallback mirrors the d3 arm so a geo result still routes by its
  // `type` tag before the capability lands (slice 3 pins the capability).
  if (
    (resultKind === "geo" ||
      (resultKind === undefined && toolResult?.type === "geo")) &&
    toolResult?.type === "geo"
  ) {
    return {
      block: { type: "geo", content: toolResult },
      sseResult: toolResult ?? undefined,
    };
  }

  // Help (#1049). platform_help's result is the block, built here from the
  // tool's own output so the quoted entries reach the user exactly as the
  // tool chose them; the model's text sits outside the block. A result that
  // isn't a valid help block makes no block at all.
  if (resultKind === "help") {
    const parsed = HelpBlockContentSchema.safeParse(toolResult);
    if (!parsed.success) return null;
    return {
      block: { type: "help", content: parsed.data },
      sseResult: parsed.data,
    };
  }

  // Invitation (#847). member_invite / invitation_show return an invitation
  // without its link; the block's button gets a fresh link in the browser.
  // The schema is strict, so a result carrying a link (or a relayed
  // { error, code }) makes no block.
  if (resultKind === "invitation") {
    const parsed = InvitationBlockContentSchema.safeParse(toolResult);
    if (!parsed.success) return null;
    return {
      block: { type: "invitation", content: parsed.data },
      sseResult: parsed.data,
    };
  }

  if (resultKind === "data-table" || toolResult?.type === "data-table") {
    // Handle path (#85 Phase 1): the tool returned a queryHandle
    // envelope instead of inline rows. Route it through the
    // streaming-table block so the frontend hydrates via the Redis
    // snapshot. The envelope is the block content verbatim (web layer
    // detects `queryHandle` + renders the table widget).
    if (toolResult != null && typeof toolResult.queryHandle === "string") {
      const handleContent = {
        type: "data-table" as const,
        queryHandle: toolResult.queryHandle,
        rowCount: toolResult.rowCount,
        schema: toolResult.schema,
        samplePeek: toolResult.samplePeek,
        truncated: toolResult.truncated,
        // #349: the durable pipeline must survive the whitelist — dropping it
        // here is what made every table block terminal. Spread so a legacy
        // result (no pipeline) leaves the key absent rather than undefined.
        ...(toolResult.pipeline != null
          ? { pipeline: toolResult.pipeline }
          : {}),
      };
      return {
        block: { type: "data-table" as const, content: handleContent },
        sseResult: handleContent,
      };
    }
    const rows = Array.isArray(toolResult)
      ? (toolResult as Record<string, unknown>[])
      : Array.isArray(toolResult?.rows)
        ? (toolResult!.rows as Record<string, unknown>[])
        : [];
    // #120: never surface an empty data-table. A data-table tool whose
    // result carries neither a handle nor rows produces no block — this
    // is what made cluster/detect_outliers (now resultKind "scalar")
    // emit spurious empty widgets when they were in ROW_SET_TOOLS.
    if (rows.length === 0) return null;
    const columns = Object.keys(rows[0] as object);
    const dataTableContent = {
      type: "data-table" as const,
      columns,
      rows,
      // #1349: the number columns' units, for the table's cells.
      ...(toolResult?.numberColumns != null
        ? { numberColumns: toolResult.numberColumns }
        : {}),
      // #349: see the handle arm above — inline tables were the other half of
      // the terminal-snapshot defect.
      ...(toolResult?.pipeline != null
        ? { pipeline: toolResult.pipeline }
        : {}),
    };
    return {
      block: { type: "data-table" as const, content: dataTableContent },
      sseResult: dataTableContent,
    };
  }

  if (resultKind === "mutation-result" && toolResult != null) {
    // #1156: parse the standard write result. One that doesn't parse, or
    // changed nothing (items empty), builds no block; the agent's prose still
    // reports it. Lists are capped; `count` stays the true total.
    const parsed = MutationToolResultSchema.safeParse(toolResult);
    if (!parsed.success) return null;
    const result = parsed.data;
    const count = result.count ?? result.items.length;
    const items = result.items.slice(0, MUTATION_ITEM_CAP);
    const extras = {
      ...(result.target ? { target: result.target } : {}),
      ...(result.unchanged?.length
        ? { unchanged: result.unchanged.slice(0, MUTATION_ITEM_CAP) }
        : {}),
      ...(result.refused?.length
        ? { refused: result.refused.slice(0, MUTATION_ITEM_CAP) }
        : {}),
    };
    const base = {
      type: "mutation-result" as const,
      operation: result.operation,
      entity: result.entity,
    };
    const mutationContent =
      items.length === 1
        ? { ...base, item: items[0], ...extras }
        : {
            ...base,
            count: Math.max(count, items.length),
            items,
            ...extras,
          };
    return {
      block: { type: "mutation-result" as const, content: mutationContent },
      sseResult: mutationContent,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * #1244: give the calls a stopped turn left without a result the outcome
 * their tool reached. A run that finished gets its result (or its error) as
 * if the SDK had emitted it; one still running after
 * {@link TOOL_SETTLE_TIMEOUT_MS} is saved as {@link ApiCode.TOOL_OUTCOME_UNKNOWN}.
 * A call whose tool never started stays an orphan and is dropped on save.
 */
async function settleToolRuns(
  ctx: StreamContext,
  runs: Map<string, Promise<ToolRunOutcome>>,
  timeoutMs: number = TOOL_SETTLE_TIMEOUT_MS
): Promise<void> {
  const answered = new Set(
    ctx.assistantBlocks
      .filter((b) => b.type === "tool-result")
      .map((b) => b.toolCallId)
  );
  const pending = ctx.assistantBlocks.filter(
    (b) =>
      b.type === "tool-call" &&
      typeof b.toolCallId === "string" &&
      !answered.has(b.toolCallId) &&
      runs.has(b.toolCallId)
  );
  if (pending.length === 0) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    for (const call of pending) {
      const toolCallId = call.toolCallId as string;
      const toolName = call.toolName as string;
      const outcome = await Promise.race([runs.get(toolCallId)!, timedOut]);
      if (outcome === "timeout") {
        ctx.assistantBlocks.push({
          type: "tool-result",
          toolCallId,
          toolName,
          content: {
            error: {
              code: ApiCode.TOOL_OUTCOME_UNKNOWN,
              message:
                "The answer stopped while this tool was still running, so its outcome isn't known. It may still have finished.",
            },
          },
        });
        const endEvent: ToolCallEndEvent = {
          type: "tool_call_end",
          toolCallId,
          toolName,
        };
        ctx.sse.send("tool_call_end", endEvent);
      } else if (outcome.ok) {
        handleToolResult(ctx, {
          toolCallId,
          toolName,
          output: outcome.output,
        });
      } else {
        handleToolError(ctx, { toolCallId, toolName, error: outcome.error });
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/** The source column a bulk transform's failure keys are values of. */
function failureKeyColumn(metadata: unknown): string {
  const keyField = (metadata as { keyField?: unknown } | null | undefined)
    ?.keyField;
  return typeof keyField === "string" ? keyField : "entity_record_id";
}

export class PortalService {
  // -------------------------------------------------------------------------
  // createPortal
  // -------------------------------------------------------------------------

  /**
   * Create a new portal for a station.
   *
   * Validates the station, creates the DB row, and returns the portal ID
   * plus station context.
   *
   * #1079: an `initialMessage` (already trimmed by the contract) is the
   * portal's first user turn. The order is fixed so an invalid or refused
   * request never consumes a turn: validate, then ask the agent-turn ceiling,
   * then write the portal and (when admitted) its user row in one
   * transaction. A refused message still creates the portal; the outcome
   * says why there's no turn.
   *
   * Admission counts the turn as it admits it, so a write that fails after
   * admission (a DB error, a pool admission timeout) still counts one turn
   * against the ceiling with nothing stored. The send route behaves the same
   * way: its admission also runs before its write. The ceiling is a rate
   * limit on attempts, not a ledger, so this isn't compensated (#1137 code
   * review).
   */
  static async createPortal({
    stationId,
    organizationId,
    userId,
    initialMessage,
    timeZone,
  }: {
    stationId: string;
    organizationId: string;
    userId: string;
    initialMessage?: string;
    /** #1407: the sender's browser zone, stored on the initial message. */
    timeZone?: string;
  }): Promise<CreatePortalResult> {
    const repo = DbService.repository;

    const station = await repo.stations.findById(stationId);
    if (!station || station.organizationId !== organizationId) {
      throw new ApiError(404, ApiCode.STATION_NOT_FOUND, "Station not found");
    }

    // Validate the station has at least one tool pack enabled, of **either**
    // kind (#306). This used to count built-in slugs only, which made a
    // custom-only station unable to open a portal at all — a phase-1 rule that
    // outlived its era: since #214 `buildAnalyticsTools` accepts
    // builtin-or-custom, so the executor already treats a custom-only
    // station as valid.
    const enabled = await repo.stationToolpacks.findByStationId(stationId);
    const enabledPackCount = enabled.filter(
      (r) => r.builtinSlug !== null || r.organizationToolpackId !== null
    ).length;
    if (enabledPackCount === 0) {
      throw new ApiError(
        400,
        ApiCode.PORTAL_STATION_NO_TOOLS,
        "Station must have at least one tool pack enabled"
      );
    }

    // Auto-generate portal name from current date
    const now = SystemUtilities.utc.now().getTime();
    const name = `Portal — ${SystemUtilities.utc.format(now, "MMM d, yyyy")}`;

    // Admission runs after validation and before any write, so a station
    // that can't open a portal never burns a turn.
    const admission =
      initialMessage === undefined
        ? undefined
        : await AgentTurnCeilingService.checkAdmission(organizationId);

    const portal = await DbService.transaction(async (tx) => {
      const created = await repo.portals.create(
        {
          id: SystemUtilities.id.v4.generate(),
          organizationId,
          stationId,
          name,
          lastOpened: null,
          created: now,
          createdBy: userId,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        },
        tx
      );
      if (initialMessage !== undefined && admission?.allowed) {
        // The row shape `addMessage` writes for a sent turn.
        await repo.portalMessages.create(
          {
            id: SystemUtilities.id.v4.generate(),
            portalId: created.id,
            organizationId,
            role: "user",
            blocks: [{ type: "text", content: initialMessage }],
            timeZone: timeZone ?? null,
            created: now,
            createdBy: userId,
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          },
          tx
        );
      }
      return created;
    });

    let outcome: InitialMessageOutcome | undefined;
    if (admission) {
      outcome = admission.allowed
        ? { status: "pending" }
        : {
            status: "refused",
            code: "AGENT_TURN_LIMITED",
            message: AgentTurnCeilingService.refusalMessage(admission),
            retryAfterSeconds: admission.retryAfterSeconds,
          };
    }

    const stationContext = await buildStationContext({
      station,
      organizationId,
      userId,
      viewerTimeZone: timeZone,
    });

    logger.info(
      { portalId: portal.id, stationId, initialMessage: outcome?.status },
      "Portal created"
    );
    return {
      portalId: portal.id,
      stationContext,
      ...(outcome && { initialMessage: outcome }),
    };
  }

  // -------------------------------------------------------------------------
  // getPortal
  // -------------------------------------------------------------------------

  /**
   * Load a portal, its message history, and reconstruct the full ModelMessage[]
   * array (user + assistant turns, including tool call/result pairs) for
   * multi-turn continuity with `streamText`.
   */
  static async getPortal(
    portalId: string,
    opts?: { include?: string[] }
  ): Promise<PortalWithMessages> {
    const repo = DbService.repository;

    const portal = await repo.portals.findById(portalId);
    if (!portal) {
      throw new ApiError(404, ApiCode.PORTAL_NOT_FOUND, "Portal not found");
    }

    // #1038: a message stored before rows stopped being kept still leaves the
    // API without them, to the UI and to the model alike.
    const messages = (await repo.portalMessages.findByPortal(portalId)).map(
      stripStoredMessage
    );
    // #726 (review): the model messages are built on access only. The UI's
    // GET reads portal + messages and never pays for the projection.
    let replay: ReconstructedMessages | undefined;

    const result: PortalWithMessages = {
      portal,
      messages,
      get coreMessages() {
        return (replay ??= reconstructModelMessages(messages)).messages;
      },
      get settledMessageCount() {
        return (replay ??= reconstructModelMessages(messages)).settledCount;
      },
    };

    if (opts?.include?.includes("pinnedResults")) {
      const allPins = await repo.portalResults.findMany(
        and(eq(portalResults.portalId, portalId))
      );

      result.pinnedBlocks = allPins
        .filter((r) => r.messageId != null && r.blockIndex != null)
        .map((r) => ({
          messageId: r.messageId!,
          blockIndex: r.blockIndex!,
          portalResultId: r.id,
        }));
    }

    return result;
  }

  // -------------------------------------------------------------------------
  // addMessage
  // -------------------------------------------------------------------------

  /**
   * Persist a single-block message to the DB.
   *
   * Wraps the plain `content` string in a `{ type: "text", content }` block.
   * Used by route handlers to persist user turns before starting the stream.
   */
  static async addMessage(
    portalId: string,
    {
      role,
      content,
      timeZone,
    }: {
      role: "user" | "assistant";
      content: string;
      /** #1407: the sender's browser zone, when the send carried one. */
      timeZone?: string;
    },
    /** #685: the caller who sent it; the message is theirs. */
    userId: string
  ): Promise<PortalMessageSelect> {
    const repo = DbService.repository;

    const portal = await repo.portals.findById(portalId);
    if (!portal) {
      throw new ApiError(404, ApiCode.PORTAL_NOT_FOUND, "Portal not found");
    }

    const now = SystemUtilities.utc.now().getTime();
    const blocks: Record<string, unknown>[] = [{ type: "text", content }];

    return repo.portalMessages.create({
      id: SystemUtilities.id.v4.generate(),
      portalId,
      organizationId: portal.organizationId,
      role,
      blocks,
      timeZone: timeZone ?? null,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    });
  }

  // -------------------------------------------------------------------------
  // notifyJobTerminal (#85 Phase 2 slice 3)
  // -------------------------------------------------------------------------

  /**
   * Called by the worker hook after a portal-bound job reaches a
   * terminal status. Two side effects:
   *
   *   1. Persist a synthetic assistant-role message into the portal's
   *      message history. The message is template-driven (text summary
   *      + a failure-table block when applicable); no agent re-prompt.
   *   2. Publish a `bulk_job_terminal` event on the portal-events
   *      Pub/Sub channel so live clients see the terminal event
   *      immediately and unlock the chat input.
   *
   * Idempotency: the assistant message is keyed on jobId via a tag in
   * the block content. A second call for the same jobId would create a
   * duplicate row today — the worker hook (see jobs.worker.ts) guards
   * against double-invocation by checking the job's status before
   * firing.
   */
  static async notifyJobTerminal(
    portalId: string,
    jobId: string,
    terminal: {
      status: "completed" | "failed" | "cancelled";
      recordsProcessed: number;
      recordsFailed: number;
      /** #1425: records written to every target. Absent on a result from
       *  before it was counted. */
      recordsSucceeded?: number;
      durationMs: number;
      partialFailures?: Array<{
        sourceKey: string;
        /** #1441: set on a failure about the record's key. */
        sourceRecordId?: string;
        error: Record<string, unknown>;
      }>;
      /** #1422: each target's filled and added counts. */
      writesByTarget?: BulkTransformTargetWrites[];
      /** #1489: failures the job's result left out of `partialFailures`. */
      partialFailuresOmitted?: number;
      errorMessage?: string;
    }
  ): Promise<void> {
    const repo = DbService.repository;
    const portal = await repo.portals.findById(portalId);
    if (!portal) {
      logger.warn(
        { portalId, jobId },
        "notifyJobTerminal: portal not found; skipping"
      );
      return;
    }

    // #685: the message (and its precompute) belongs to the member who started
    // the job, read from the job row rather than inferred from the portal.
    const job = await repo.jobs.findById(jobId);
    const authorId = job?.createdBy ?? portal.createdBy;

    const blocks: Record<string, unknown>[] = [];
    // #1423: the history replay reads this to give the model the report as
    // the platform's note, never as its own earlier reply.
    const reasonsAs = (reasonFor: typeof userReason) =>
      failureReasons(
        terminal.partialFailures,
        terminal.partialFailuresOmitted ?? 0,
        reasonFor
      );
    const reportBlock = (
      outcome: string,
      ...closing: string[]
    ): Record<string, unknown> => {
      const text = (reasons: string[]) =>
        [
          outcome,
          ...reasons,
          ...targetWritesReport(terminal.writesByTarget),
          ...closing,
        ].join(" ");
      const forUser = text(reasonsAs(userReason));
      const forModel = text(reasonsAs(modelReason));
      return {
        type: "text",
        jobReport: {
          jobId,
          status: terminal.status,
          ...(forModel !== forUser && {
            modelText: `${forModel} ${REASON_HELD_BACK}`,
          }),
        },
        content: forUser,
      };
    };

    if (terminal.status === "completed") {
      const seconds = Math.max(1, Math.round(terminal.durationMs / 1000));
      // #1425: `recordsFailed` counts one entry per failing target, so
      // processed minus failed isn't a record count; the success count is.
      const written =
        terminal.recordsSucceeded ??
        Math.max(0, terminal.recordsProcessed - terminal.recordsFailed);
      const done =
        written < terminal.recordsProcessed
          ? `Done — ${written} of ${terminal.recordsProcessed} records written in ${seconds}s.`
          : `Done — ${terminal.recordsProcessed} records written in ${seconds}s.`;
      blocks.push(reportBlock(done));
    } else if (terminal.status === "cancelled") {
      blocks.push(
        reportBlock(
          `Cancelled at ${terminal.recordsProcessed} records. Already-committed batches are preserved.`
        )
      );
    } else {
      blocks.push(
        reportBlock(
          failedOutcome(terminal),
          ...keptWrites(terminal.writesByTarget)
        )
      );
    }

    if (terminal.partialFailures && terminal.partialFailures.length > 0) {
      blocks.push({
        type: "bulk-failures-table",
        content: {
          jobId,
          failures: terminal.partialFailures,
          // #1418: the column the failed keys are values of, so a retry
          // filters on it: the job's keyField, or the record id when the
          // job had none (every write targeted its source).
          // Left out when the job row is gone: the column is unknown.
          ...(job && { sourceKeyColumn: failureKeyColumn(job.metadata) }),
        },
      });
    }

    const now = SystemUtilities.utc.now().getTime();
    const bulkMessageId = SystemUtilities.id.v4.generate();
    await repo.portalMessages.create({
      id: bulkMessageId,
      portalId,
      organizationId: portal.organizationId,
      role: "assistant",
      blocks: storableBlocks(blocks, portalId),
      // #1179: a job's report, not a model's reply.
      model: null,
      created: now,
      createdBy: authorId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    });
    // #542: precompute dissolve coverage for any large polygon map block so its
    // low-zoom tiles never-drop before the user pins.
    await Promise.all(
      blocks.map((block, blockIndex) =>
        DissolvePrecomputeService.enqueueForMessageBlock({
          messageId: bulkMessageId,
          blockIndex,
          organizationId: portal.organizationId,
          userId: authorId,
          block,
        })
      )
    );

    const channel = `${PORTAL_EVENTS_CHANNEL_PREFIX}${portalId}`;
    const redis = getRedisClient();
    await redis.publish(
      channel,
      JSON.stringify({
        type: "bulk_job_terminal",
        jobId,
        portalId,
        status: terminal.status,
        recordsProcessed: terminal.recordsProcessed,
        recordsFailed: terminal.recordsFailed,
        timestamp: now,
      })
    );

    logger.info(
      {
        portalId,
        jobId,
        status: terminal.status,
        recordsProcessed: terminal.recordsProcessed,
      },
      "notifyJobTerminal: assistant message persisted + portal SSE published"
    );
  }

  // -------------------------------------------------------------------------
  // resetPortal
  // -------------------------------------------------------------------------

  /**
   * Delete all messages associated with a portal, resetting the conversation.
   */
  static async resetPortal(portalId: string): Promise<number> {
    const repo = DbService.repository;

    const portal = await repo.portals.findById(portalId);
    if (!portal) {
      throw new ApiError(404, ApiCode.PORTAL_NOT_FOUND, "Portal not found");
    }

    const count = await repo.portalMessages.deleteByPortal(portalId);
    logger.info({ portalId, deletedMessages: count }, "Portal reset");
    return count;
  }

  // -------------------------------------------------------------------------
  // streamResponse
  // -------------------------------------------------------------------------

  /*
   * ── LangGraph Migration Seam ──────────────────────────────────────────
   *
   * When we migrate to LangGraph, this method is the primary swap point.
   *
   * What changes:
   *   - Replace `streamText()` with `graph.stream()` from @langchain/langgraph
   *   - The graph will own the agentic loop (tool dispatch, retries, routing)
   *   - LangGraph checkpoints replace our manual ModelMessage[] persistence
   *
   * What stays the same:
   *   - API contract: SSE events (delta, tool_result, done) are unchanged
   *   - DB schema: portal_messages.blocks continues to store ModelMessage[] parts
   *   - Tool definitions: analytics tools remain identical (LangGraph uses the
   *     same Zod-based tool schema as Vercel AI SDK)
   *
   * Mapping table:
   *   Current primitive          → LangGraph equivalent
   *   ─────────────────────────────────────────────────────
   *   streamText()               → graph.stream()
   *   stepCountIs(10)            → recursion_limit: 10
   *   result.fullStream          → graph event stream
   *   ModelMessage[]              → LangGraph checkpoint state
   *   tool-call / tool-result    → ToolNode messages
   *   assistantBlocks persistence→ checkpoint persistence (auto)
   * ────────────────────────────────────────────────────────────────────────
   */

  /**
   * Run the Claude agentic loop and stream results to the client via SSE.
   *
   * Events emitted:
   *  - `delta`       — text chunk from the model
   *  - `tool_result` — d3 chart, data-table, or structured result
   *  - `done`        — stream finished; carries the persisted messageId
   *
   * Persistence:
   *  Blocks store the full ModelMessage[] representation of the assistant turn,
   *  including `tool-call` and `tool-result` content parts. This is the
   *  LangGraph checkpoint format; only rendered display blocks are sent as SSE
   *  events, but all parts are persisted for multi-turn reconstruction.
   */
  static async streamResponse({
    portalId,
    messages,
    stationContext,
    organizationId,
    userId,
    settledMessageCount = 0,
    sse,
    abortSignal,
    cancelledBy,
    pendingUserMessageId,
  }: {
    portalId: string;
    messages: ModelMessage[];
    stationContext: StationContext;
    organizationId: string;
    userId: string;
    /** #1226: leading `messages` the next turn resends unchanged; 0 places
     *  no history cache marker. */
    settledMessageCount?: number;
    sse: SseUtil;
    /** #1244: aborts the turn. Reason {@link TURN_CANCELLED_REASON} saves it
     *  as cancelled; any other reason ends it as a failure. */
    abortSignal?: AbortSignal;
    /** #1244: who cancelled, read when the turn is cancelled. */
    cancelledBy?: () => string | undefined;
    /** #1244: the user row this turn answers, whose cancel flag it checks
     *  before it starts and before each step. */
    pendingUserMessageId?: string;
  }): Promise<void> {
    // #1232: two system messages. The AI service cache-marks the first,
    // which holds no station or user data, so every user of every station
    // with these packs shares its cache entry.
    const { stable, variable } = buildSystemPrompt(stationContext);

    // #1244: the turn's own controller, so a cancel seen at a step boundary
    // can stop it too. It follows the caller's signal, reason included.
    const turn = new AbortController();
    if (abortSignal) {
      if (abortSignal.aborted) turn.abort(abortSignal.reason);
      else
        abortSignal.addEventListener(
          "abort",
          () => turn.abort(abortSignal.reason),
          { once: true }
        );
    }
    let flaggedBy: string | undefined;
    const cancelFlag = async (): Promise<string | null> =>
      pendingUserMessageId
        ? PortalTurnGuardService.cancelRequestedBy(
            portalId,
            pendingUserMessageId
          )
        : null;
    const whoCancelled = (): string => flaggedBy ?? cancelledBy?.() ?? userId;

    // A cancel that arrived before the turn started: settle it unanswered.
    const early = await cancelFlag();
    if (early) {
      flaggedBy = early;
      await PortalService.saveCancelledTurn({
        portalId,
        userId,
        sse,
        blocks: [],
        cancelledBy: whoCancelled(),
        model: null,
      });
      return;
    }

    // #1244: runs are recorded so a stopped turn can save what they did.
    // #1179: AiService.stream stays synchronous, so the org's saved agent
    // model is loaded here (fail-open to the default) and passed in.
    const [builtTools, selection] = await Promise.all([
      ToolService.buildAnalyticsTools(
        organizationId,
        stationContext.stationId,
        userId,
        portalId,
        { viewerTimeZone: stationContext.viewerTimezone }
      ),
      AiModelSelectionService.forCall(organizationId, "agent"),
    ]);
    // #1489: closed once this turn has started a bulk job.
    const gate: TurnToolGate = { closed: false };
    const { tools: analyticsTools, runs: toolRuns } = trackToolRuns(
      gateTools(builtTools, gate)
    );

    // The agent runs on the `agent` model role (#1172): the AI service picks
    // the model, timeouts and retries, and logs the turn's usage. The stream
    // is lazy in AI SDK v6 — it returns immediately and errors surface
    // during fullStream iteration or as "error" chunks.
    const { result, attribution } = AiService.stream({
      role: "agent",
      organizationId,
      selection,
      system: [
        { role: "system", content: stable },
        { role: "system", content: variable },
      ],
      messages,
      tools: analyticsTools,
      stopWhen: [stepCountIs(10), endsOnSelfContainedBlocks, endsOnStartedJob],
      prepareStep: cancellableStepPrep(narrationStepPrep(gate), async () => {
        // #1244: a cancel this instance missed on the channel stops the
        // turn before its next model call.
        const by = await cancelFlag();
        if (by && !turn.signal.aborted) {
          flaggedBy = by;
          turn.abort(TURN_CANCELLED_REASON);
        }
      }),
      settledMessages: settledMessageCount,
      abortSignal: turn.signal,
    });
    logger.info({ portalId, ...attribution }, "Agent turn started");
    // #1179: the stored reply names the model that wrote it.
    const model = toModelAttribution(attribution);

    // Accumulate assistant content blocks (full ModelMessage[] parts)
    const ctx: StreamContext = {
      assistantBlocks: [],
      sse,
      currentText: "",
      invalidToolCalls: new Map(),
    };

    // Set while one of our own handlers runs, so a failure there isn't
    // reported as the AI service's (#1172).
    let handling = false;
    try {
      for await (const chunk of result.fullStream) {
        handling = true;
        if (chunk.type === "text-delta") {
          handleTextDelta(ctx, chunk.text);
        } else if (chunk.type === "tool-call") {
          handleToolCall(ctx, chunk);
        } else if (chunk.type === "tool-result") {
          handleToolResult(ctx, chunk);
        } else if (chunk.type === "tool-error") {
          handleToolError(ctx, chunk);
        } else if (chunk.type === "abort") {
          // #1244: the SDK's end-of-stream for an aborted turn.
          break;
        } else if (chunk.type === "error") {
          if (turn.signal.aborted) break;
          // AI SDK v6 emits error chunks instead of always throwing.
          // Surface the error to the client and abort the stream. The
          // client gets the AI service's fixed copy, never the provider's
          // text (#1172).
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const err = (chunk as any).error;
          logger.error({ portalId, error: err }, "AI stream error chunk");
          sse.sendError(
            AiService.toAiCallError("agent", err, attribution).message
          );
          return;
        } else if (chunk.type === "finish") {
          if (ctx.currentText) {
            ctx.assistantBlocks.push({
              type: "text",
              content: ctx.currentText,
            });
            ctx.currentText = "";
          }
        }
        handling = false;
      }
    } catch (error) {
      if (handling) {
        logger.error({ portalId, error }, "Portal stream handler failed");
        sse.sendError(PORTAL_TURN_FAILED_MESSAGE);
        return;
      }
      // #1244: an abort can surface as a throw; it's settled below.
      if (!turn.signal.aborted) {
        // The stream itself threw (a network failure, a provider error).
        logger.error({ portalId, error }, "AI stream error");
        sse.sendError(
          AiService.toAiCallError("agent", error, attribution).message
        );
        return;
      }
    }

    // Final flush in case stream ended without a finish event
    if (ctx.currentText) {
      ctx.assistantBlocks.push({ type: "text", content: ctx.currentText });
      ctx.currentText = "";
    }

    // #1244: an aborted turn keeps what completed, tools still running
    // included, so the saved row answers the question and a reopen doesn't
    // run the turn (and its writes) again. A cancel ends in its notice; the
    // time limit in a line saying so. A turn another connection took over
    // saves nothing: that connection answers it.
    if (turn.signal.aborted) {
      const reason: unknown = turn.signal.reason;
      if (reason === TURN_SUPERSEDED_REASON) {
        logger.warn({ portalId }, "Agent turn superseded");
        sse.sendError(
          "This message is still being answered — reopen the portal to see the reply."
        );
        return;
      }
      await settleToolRuns(ctx, toolRuns);
      if (reason === TURN_CANCELLED_REASON) {
        await PortalService.saveCancelledTurn({
          portalId,
          userId,
          sse,
          blocks: ctx.assistantBlocks,
          cancelledBy: whoCancelled(),
          model,
        });
        return;
      }
      logger.warn({ portalId, reason }, "Agent turn aborted");
      const stopped = await PortalService.persistAssistantTurn({
        portalId,
        userId,
        model,
        blocks: [
          ...ctx.assistantBlocks,
          { type: "text", content: TURN_TIME_LIMIT_TEXT },
        ],
      });
      const doneEvent: DoneEvent = {
        type: "done",
        portalId,
        messageId: stopped.id,
        model,
      };
      sse.send("done", doneEvent);
      return;
    }

    const savedMessage = await PortalService.persistAssistantTurn({
      portalId,
      userId,
      model,
      blocks: ctx.assistantBlocks,
    });

    const doneEvent: DoneEvent = {
      type: "done",
      portalId,
      messageId: savedMessage.id,
      model,
    };
    sse.send("done", doneEvent);

    logger.info(
      { portalId, messageId: savedMessage.id },
      "Portal stream complete"
    );
  }

  /**
   * Save an assistant turn's blocks: orphaned tool-calls dropped, NULs
   * stripped, and dissolve coverage precomputed for its map blocks (#542).
   */
  private static async persistAssistantTurn({
    portalId,
    userId,
    blocks,
    model,
  }: {
    portalId: string;
    userId: string;
    blocks: StreamContext["assistantBlocks"];
    /** #1179: the model behind the turn; null when none ran. */
    model: AiModelAttribution | null;
  }): Promise<PortalMessageSelect> {
    // Strip orphaned tool-call blocks that have no matching tool-result.
    // This can happen when the step limit (stopWhen) is reached, or the turn
    // is stopped (#1244), after the model emits tool-call chunks but before
    // the SDK executes those tools. A stopped turn's tool that did start has
    // a result by now (`settleToolRuns`).
    const resultIds = new Set(
      blocks.filter((b) => b.type === "tool-result").map((b) => b.toolCallId)
    );
    const assistantBlocks = storableBlocks(
      blocks.filter(
        (b) => b.type !== "tool-call" || resultIds.has(b.toolCallId)
      ),
      portalId
    );

    const repo = DbService.repository;
    const portal = await repo.portals.findById(portalId);
    if (!portal) {
      throw new ApiError(404, ApiCode.PORTAL_NOT_FOUND, "Portal not found");
    }

    const now = SystemUtilities.utc.now().getTime();
    const savedMessage = await repo.portalMessages.create({
      id: SystemUtilities.id.v4.generate(),
      portalId,
      organizationId: portal.organizationId,
      role: "assistant",
      blocks: assistantBlocks,
      model,
      created: now,
      // #685: the turn runs as the caller; its reply is theirs.
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    });
    // #542: precompute dissolve coverage for any large polygon map block so its
    // low-zoom tiles never-drop before the user pins.
    await Promise.all(
      assistantBlocks.map((block, blockIndex) =>
        DissolvePrecomputeService.enqueueForMessageBlock({
          messageId: savedMessage.id,
          blockIndex,
          organizationId: portal.organizationId,
          userId,
          block,
        })
      )
    );
    return savedMessage;
  }

  /**
   * #1244: settle a cancelled turn. Saves what completed (text so far, the
   * tool calls that ran and their results, so writes that landed stay
   * visible) followed by a `turn-cancelled` block, then sends
   * `turn_cancelled` in place of `done`. The saved row answers the user's
   * question, so a reconnect replays it rather than re-running the turn.
   */
  private static async saveCancelledTurn({
    portalId,
    userId,
    sse,
    blocks,
    cancelledBy,
    model,
  }: {
    portalId: string;
    userId: string;
    sse: SseUtil;
    blocks: StreamContext["assistantBlocks"];
    cancelledBy: string;
    /** #1179: null when the turn was cancelled before a model ran. */
    model: AiModelAttribution | null;
  }): Promise<void> {
    const content: TurnCancelledBlockContent = {
      cancelledAt: SystemUtilities.utc.now().getTime(),
      cancelledBy,
    };
    const savedMessage = await PortalService.persistAssistantTurn({
      portalId,
      userId,
      blocks: [...blocks, { type: TURN_CANCELLED_BLOCK_TYPE, content }],
      model,
    });
    const event: TurnCancelledEvent = {
      type: "turn_cancelled",
      portalId,
      messageId: savedMessage.id,
      model,
    };
    sse.send("turn_cancelled", event);
    logger.info(
      { portalId, messageId: savedMessage.id, cancelledBy },
      "Agent turn cancelled"
    );
  }

  // -------------------------------------------------------------------------
  // replayTurn (#504)
  // -------------------------------------------------------------------------

  /**
   * Re-emit a persisted assistant turn over SSE **without calling the model**.
   *
   * The #504 reconnect guard uses this: when a dropped `EventSource`
   * reconnects and the turn is already answered (or completes while the
   * reconnect waits), the stored blocks are replayed as the same
   * `delta` / `tool_result` events a live turn produces — closing the
   * double-spend while keeping the answer visible with zero web change.
   *
   * It walks the same two block kinds `streamResponse` emits to the client:
   * `text` parts become `delta`, and raw `tool-result` parts are routed
   * through {@link resolveDisplayBlock} (identical to the live
   * `handleToolResult` path) so a display result re-emits its `tool_result`.
   * `tool-call` parts and the derived display blocks are skipped — the former
   * has no render, the latter is reconstructed client-side from the
   * `tool_result` event. No `tool_call` / `tool_call_end` steps are sent: the
   * turn is already complete, so the transient activity spinner has nothing to
   * show.
   */
  static replayTurn(
    sse: SseUtil,
    storedMessage: PortalMessageSelect,
    portalId: string
  ): void {
    // #1038: replays what the message keeps, never rows. A table's event then
    // carries no data; the client refetches the portal on `done` and its
    // persisted widgets read live.
    const assistantMessage = stripStoredMessage(storedMessage);
    let cancelled = false;
    for (const block of assistantMessage.blocks) {
      const type = block.type as string | undefined;

      // #1244: a cancelled answer ends as it did live, in turn_cancelled.
      if (type === TURN_CANCELLED_BLOCK_TYPE) {
        cancelled = true;
        continue;
      }

      if (type === "text" && typeof block.content === "string") {
        const event: DeltaEvent = { type: "delta", content: block.content };
        sse.send("delta", event);
        continue;
      }

      if (type === "tool-result") {
        const toolName = block.toolName as string | undefined;
        if (!toolName) continue;
        const content =
          (block.content as Record<string, unknown> | undefined) ?? null;
        const display = resolveDisplayBlock(toolName, content);
        if (display) {
          const event: ToolResultEvent = {
            type: "tool_result",
            toolName,
            result: display.sseResult ?? content ?? undefined,
          };
          sse.send("tool_result", event);
        }
      }
    }

    if (cancelled) {
      const event: TurnCancelledEvent = {
        type: "turn_cancelled",
        portalId,
        messageId: assistantMessage.id,
        model:
          AiModelAttributionSchema.safeParse(storedMessage.model).data ?? null,
      };
      sse.send("turn_cancelled", event);
    } else {
      const doneEvent: DoneEvent = {
        type: "done",
        portalId,
        messageId: assistantMessage.id,
        // #1180: the replayed turn's stored model, as the live turn sent it.
        model:
          AiModelAttributionSchema.safeParse(storedMessage.model).data ?? null,
      };
      sse.send("done", doneEvent);
    }

    logger.info(
      { portalId, messageId: assistantMessage.id },
      "Portal turn replayed (no model call)"
    );
  }
}

// ---------------------------------------------------------------------------
// ModelMessage[] reconstruction
// ---------------------------------------------------------------------------

/**
 * Number of most-recent assistant messages whose tool results are replayed in
 * full. Older tool results are replaced with a compact summary.
 */
const RECENT_TURNS_FULL_RESULTS = 2;

/**
 * #1038: a row result is never stored, so history names its shape — columns,
 * count — and says to re-run it for values. Applied to whatever the message
 * holds, so a caller that skipped `stripStoredMessage` replays no rows either.
 */
function storedSummary(toolName: string, content: unknown): string | null {
  const stored = toStoredToolResult(content);
  return isStoredResultSummary(stored)
    ? describeStoredResult(toolName, stored)
    : null;
}

/**
 * #726: a recent turn's tool result as the model reads it on replay — the same
 * projection the live step sent (`toModelOutput`), so the model's account of
 * a result doesn't change between turns. A row result is its stored summary.
 *
 * #1226: byte for byte what the live step sent, so the next turn reads that
 * history from the prompt cache instead of rewriting it. That it is from an
 * earlier turn (#1071) is said by its position, before the user's latest
 * message: {@link EARLIER_RESULTS_REMINDER} and the system prompt's rule.
 */
function replayResult(toolName: string, content: unknown): unknown {
  return storedSummary(toolName, content) ?? toModelView(content);
}

/**
 * A compact placeholder for an older turn's tool result, so the model knows
 * the tool was called without the full payload.
 */
function summarizeToolResult(toolName: string, content: unknown): string {
  return (
    storedSummary(toolName, content) ??
    `[Previous ${toolName} result — truncated]`
  );
}

/**
 * Reconstruct the full Vercel AI SDK `ModelMessage[]` array from persisted
 * portal message rows. User messages become `{ role: "user", content }`.
 * Assistant messages are walked block-by-block: text parts become assistant
 * content, tool-call parts become `tool-call` content, and tool-result blocks
 * are grouped into a single `{ role: "tool", content: [...] }` message.
 *
 * To prevent unbounded prompt growth, tool-result payloads older than the
 * most recent {@link RECENT_TURNS_FULL_RESULTS} assistant messages are
 * replaced with a short summary string.
 */
interface ReconstructedMessages {
  messages: ModelMessage[];
  /** #1226: model messages built from rows before the full-results cutoff.
   *  They're already summarized, so the next turn resends them unchanged. */
  settledCount: number;
}

function reconstructModelMessages(
  messages: PortalMessageSelect[]
): ReconstructedMessages {
  // Determine the cutoff: only assistant messages within the last N keep
  // full tool-result payloads.
  const assistantIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === "assistant") assistantIndices.push(i);
  }
  const cutoff =
    assistantIndices.length > RECENT_TURNS_FULL_RESULTS
      ? assistantIndices[assistantIndices.length - RECENT_TURNS_FULL_RESULTS]
      : -1;

  const coreMessages: ModelMessage[] = [];
  let settledCount = 0;

  for (let i = 0; i < messages.length; i++) {
    if (i === cutoff) settledCount = coreMessages.length;
    const msg = messages[i];
    const blocks = (msg.blocks ?? []) as Record<string, unknown>[];
    const truncateResults = i < cutoff;

    if (msg.role === "user") {
      // User turns: extract text content from the first text block
      const textBlock = blocks.find((b) => b.type === "text");
      coreMessages.push({
        role: "user",
        content: String(textBlock?.content ?? ""),
      });
      continue;
    }

    // #1423: a job's report is the platform's, not the model's.
    const reportBlock = blocks.find(
      (b) =>
        b.type === "text" &&
        typeof b.jobReport === "object" &&
        b.jobReport !== null
    );
    if (reportBlock) {
      const failuresBlock = blocks.find(
        (b) => b.type === "bulk-failures-table"
      );
      const jobReport = reportBlock.jobReport as {
        jobId?: unknown;
        status?: unknown;
        modelText?: unknown;
      };
      coreMessages.push({
        role: "user",
        content:
          jobReportHistoryText(
            jobReport,
            // #1489: the copy without the user's data, when there is one.
            String(jobReport.modelText ?? reportBlock.content ?? "")
          ) +
          (failuresBlock
            ? jobFailuresHistoryText(
                (failuresBlock.content ?? {}) as Record<string, unknown>
              )
            : ""),
      });
      continue;
    }

    // Assistant turns: split into alternating assistant → tool message
    // pairs. A single persisted assistant row may contain multiple agentic
    // steps (text → tool-call → tool-result → text → tool-call → …).
    // The Anthropic API requires each tool-call batch to be in its own
    // assistant message, immediately followed by a tool message with the
    // matching results. Text after a tool-result belongs to the NEXT
    // assistant message (it was generated after seeing the result).

    const resultMap = new Map<string, Record<string, unknown>>();
    for (const block of blocks) {
      if (block.type === "tool-result" && block.toolCallId) {
        resultMap.set(String(block.toolCallId), block);
      }
    }

    // Walk blocks and split into steps. Each step accumulates text and
    // tool-call parts into an assistant message. When we hit a
    // tool-result, the preceding tool-calls (and their results) form a
    // complete step — flush them as an assistant + tool message pair,
    // then start a new step for any subsequent text/tool-calls.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let currentParts: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pendingCalls: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pendingResults: any[] = [];

    const flushStep = () => {
      if (pendingCalls.length > 0 && pendingResults.length > 0) {
        coreMessages.push({
          role: "assistant",
          content: [...currentParts, ...pendingCalls],
        });
        coreMessages.push({ role: "tool", content: pendingResults });
        currentParts = [];
      }
      pendingCalls = [];
      pendingResults = [];
    };

    for (const block of blocks) {
      if (block.type === TURN_CANCELLED_BLOCK_TYPE) {
        // #1244: the model reads a cancelled answer as incomplete, and the
        // history keeps alternating even when nothing completed.
        if (pendingResults.length > 0) flushStep();
        currentParts.push({ type: "text", text: TURN_CANCELLED_HISTORY_TEXT });
      } else if (block.type === "text") {
        const text = String(block.content ?? "");
        if (!text) continue;

        // If we have pending results, this text was generated AFTER the
        // model saw those results — flush the previous step first.
        if (pendingResults.length > 0) {
          flushStep();
        }

        currentParts.push({ type: "text", text });
      } else if (block.type === "tool-call") {
        // Skip orphaned tool-calls (no matching result)
        if (!resultMap.has(String(block.toolCallId))) continue;

        // If we have pending results from a prior call, flush first —
        // this tool-call belongs to the next step.
        if (pendingResults.length > 0) {
          flushStep();
        }

        pendingCalls.push({
          type: "tool-call",
          toolCallId: block.toolCallId,
          toolName: block.toolName,
          // AI SDK v6 renamed `args` → `input`. Rows saved before #1049 may
          // hold a malformed call's raw string; replay it as an object, or
          // `{}`, so one bad call can't break every later turn.
          input: asToolInput(block.input ?? block.args),
        });
      } else if (block.type === "tool-result") {
        const toolName = String(block.toolName ?? "tool");
        const raw = truncateResults
          ? summarizeToolResult(toolName, block.content)
          : replayResult(toolName, block.content);

        // The SDK's default model output (`defaultModelOutput`), so a replay
        // matches the live step: text for a string, else JSON, null for none.
        const output =
          typeof raw === "string"
            ? { type: "text" as const, value: raw }
            : { type: "json" as const, value: raw ?? null };

        pendingResults.push({
          type: "tool-result",
          toolCallId: block.toolCallId,
          toolName,
          output,
        });
      }
      // Display-only blocks (d3, data-table) are skipped —
      // they duplicate tool-result data.
    }

    flushStep();

    // Emit trailing text (assistant's final response after all tools)
    if (currentParts.length > 0) {
      coreMessages.push({ role: "assistant", content: currentParts });
    }
  }

  return { messages: coreMessages, settledCount };
}

/**
 * Build a fresh StationContext from current DB state. Called by both
 * the portal-creation path AND the per-message stream path
 * (`portal-events.router.ts`) so each chat turn sees up-to-date
 * `connectorInstances` and `entityCapabilities` — connectors attached
 * mid-session must show up in the next turn's system prompt.
 *
 * Caller passes in the resolved `station` row; the **configured** packs are
 * read from `station_toolpacks` here rather than accepted as an argument
 * (#307). That parameter used to exist to save a re-fetch when the caller
 * already had the rows in scope — and it was how the streaming path came to
 * pass `(station as any).toolPacks`, a field no station row carries, so every
 * streamed turn built its context from `[]` and the prompt's capability
 * surface was empty. Deriving here costs one query the create path repeats
 * and makes the wrong-array bug unrepresentable.
 *
 * The split against the org's entitlements also happens inside (#284) —
 * callers do not pre-filter, and must not.
 */
export async function buildStationContext(args: {
  station: { id: string; name: string };
  organizationId: string;
  /** #599: the caller — the roster is scoped to their granted curated views
   *  (the same resolution the SQL session uses), so a member is never told
   *  about entities/columns they cannot query. */
  userId: string;
  /** #1407: the zone the pending message was sent from, if any. */
  viewerTimeZone?: string;
}): Promise<StationContext> {
  const { station, organizationId, userId } = args;

  // #1100: who the agent is talking to, from the same request identity that
  // authorizes the turn, scoped to this organization. Started now, since it
  // depends on nothing below. A missing membership (proven upstream) or a
  // failed lookup degrades to the id alone; it never fails a turn.
  const callerPromise: Promise<CallerIdentity> = SeatService.getMember(
    organizationId,
    userId
  )
    .catch((error: unknown) => {
      logger.warn(
        { organizationId, userId, error },
        "Caller lookup failed; the prompt names the userId only"
      );
      return null;
    })
    .then((member) =>
      member
        ? {
            userId,
            name: member.name,
            email: member.email,
            roles: member.roles,
            roleSlugs: member.roleSlugs,
          }
        : { userId, name: null, email: null, roles: [], roleSlugs: [] }
    );

  // The station's packs — built-in and custom — from the one derivation that
  // reads both columns of the join table (#306).
  //
  // #284: configured ≠ available. buildAnalyticsTools has filtered packs
  // against the tier since #214, so a context built from the configured set
  // described tools that didn't exist in the same session. Everything below
  // gates on `effective`.
  const {
    effective: effectiveToolPacks,
    unentitled: unentitledToolPacks,
    otherPlanPacks: otherPlanToolPacks,
    customPacks: customToolPacks,
    excludedCustomPacks: excludedCustomToolPacks,
  } = await EntitlementService.resolveStationPacks(station.id, organizationId);

  const stationData = await AnalyticsService.loadStation(
    station.id,
    organizationId
  );
  const entityManagementAvailable =
    effectiveToolPacks.includes("entity_management");
  const entityCapabilities = entityManagementAvailable
    ? await resolveEntityCapabilities(station.id)
    : undefined;
  const connectorInstances: ConnectorInstanceContext[] | undefined =
    entityManagementAvailable
      ? await loadConnectorInstanceContexts(station.id)
      : undefined;
  // #615: the rule buildAnalyticsTools builds the geocode tools by, so the
  // GIS section never offers a tool the session lacks. A prompt is always
  // for a portal session.
  const gisAvailable = effectiveToolPacks.includes("gis");
  const geocoding = geocodingTools({ gis: gisAvailable, inPortal: true });
  const geocodingAvailable = gisAvailable ? geocoding.geocode : undefined;
  // #824: the same resolution the write gate uses, so the prompt says writes
  // are off exactly when the gate withheld the write tools. Only needed when
  // a write tool could exist: entity management, or bulk geocoding (#615).
  const stationWritable =
    entityManagementAvailable || geocoding.bulkGeocode
      ? (await resolveStationCapabilities(station.id)).some(
          (c) => c.capabilities.write
        )
      : undefined;
  // #1407: the org's zone, and the sender's when their message carried one.
  const { timeZone: organizationTimezone } =
    await OrganizationTimeZoneService.resolve(organizationId);
  const viewerTimezone =
    args.viewerTimeZone && isValidIanaTimeZone(args.viewerTimeZone)
      ? args.viewerTimeZone
      : undefined;

  // #599: the roster shows the caller's granted curated views (view key is the
  // queryable name), with each view's columns filtered to what the caller may
  // read — the same resolution the SQL session uses, so the two never disagree.
  // An admin resolves all attached views (via `*`); a member only their grants.
  const { views: grantedViewColumns } =
    await PortalSqlService.resolveGrantedViewColumns(
      stationScope(station.id),
      organizationId,
      userPrincipal(userId)
    );
  const stationEntitiesById = new Map(
    stationData.entities.map((e) => [e.id, e])
  );
  const entities: EntitySchema[] = grantedViewColumns.map(
    ({ view, columns }) => {
      const readableFmIds = new Set(columns.map((c) => c.fieldMappingId));
      const src = stationEntitiesById.get(view.connectorEntityId);
      return {
        id: view.connectorEntityId,
        key: view.key,
        label: view.label,
        connectorInstanceId: src?.connectorInstanceId ?? "",
        columns: (src?.columns ?? []).filter((col) =>
          readableFmIds.has(col.fieldMappingId)
        ),
      };
    }
  );

  return {
    stationId: station.id,
    stationName: station.name,
    caller: await callerPromise,
    organizationTimezone,
    viewerTimezone,
    entities,
    // #648: scope the entity-group section to the same granted views as the
    // roster above — otherwise it leaks structure metadata for entities the
    // caller cannot query.
    entityGroups: scopeEntityGroupsToEntities(
      stationData.entityGroups,
      grantedViewColumns
    ),
    effectiveToolPacks,
    unentitledToolPacks,
    otherPlanToolPacks,
    customToolPacks,
    excludedCustomToolPacks,
    entityCapabilities,
    connectorInstances,
    stationWritable,
    geocodingAvailable,
    // #674: attachment counts for the empty-station lines.
    attachments: await StationAttachmentService.countsForCaller(
      station.id,
      organizationId,
      userId
    ),
  };
}

/**
 * Load connector-instance contexts for the prompt.
 *
 * Pulled into a helper so the load order is explicit: station_instances
 * → connector_instances → connector_definitions. Returns the safe
 * projection: `id, name, display, slug`. Never includes
 * `config`, `credentials`, or `lastErrorMessage`.
 */
export async function loadConnectorInstanceContexts(
  stationId: string
): Promise<ConnectorInstanceContext[]> {
  // #1436: the connectors behind the station's attached views too, so an
  // entity reached only through a view names its connector (loadStation
  // loads that entity the same way).
  const [links, viewReach] = await Promise.all([
    stationInstancesRepo.findByStationId(stationId),
    stationViewsRepo.findReachByStationId(stationId),
  ]);
  const instanceIds = [
    ...new Set([
      ...links.map((l) => l.connectorInstanceId),
      ...viewReach.map((r) => r.connectorInstanceId),
    ]),
  ];
  if (instanceIds.length === 0) return [];

  const instances = await Promise.all(
    instanceIds.map((id) => connectorInstancesRepo.findById(id))
  );
  const liveInstances = instances.filter(
    (i): i is NonNullable<typeof i> => i !== null && i !== undefined
  );

  const defIds = [
    ...new Set(liveInstances.map((i) => i.connectorDefinitionId)),
  ];
  const defs = await Promise.all(
    defIds.map((id) => connectorDefinitionsRepo.findById(id))
  );
  const defMap = new Map(
    defs
      .filter((d): d is NonNullable<typeof d> => d !== null && d !== undefined)
      .map((d) => [d.id, d])
  );

  const result: ConnectorInstanceContext[] = [];
  for (const inst of liveInstances) {
    const def = defMap.get(inst.connectorDefinitionId);
    if (!def) continue;
    result.push({
      id: inst.id,
      name: inst.name,
      display: def.display,
      slug: def.slug,
      // #1276: an inactive type resolves read-only here too.
      writable: resolveCapabilities(def, inst).write,
      active: def.isActive,
    });
  }
  return result;
}
