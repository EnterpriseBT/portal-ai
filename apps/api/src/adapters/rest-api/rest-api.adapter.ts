/**
 * REST API connector adapter.
 *
 * Phase 1: `none` auth + `pagination: 'none'` + manual columns.
 * Single-shot fetch against each configured endpoint; records flow
 * into `entity_records` keyed by `idField` (or a synthetic source-id
 * when unset, which produces a full-replacement diff on every sync).
 *
 * Phases 2/3/4 extend this adapter rather than replacing it: phase 2
 * adds auth + testConnection, phase 3 adds pagination iterators +
 * templating + retry, phase 4 wires the probe-driven column discovery
 * into `discoverColumns`.
 */

import type {
  ApiAuthConfig,
  ApiCredentials,
  ApiEndpointConfig,
  ApiEndpointMethod,
  ConnectorInstance,
  PaginationConfig,
  RepeatedSourceIds,
  SyncTruncation,
} from "@portalai/core/models";
import { resolveColumnUnit } from "@portalai/core/models";
import { createHash } from "node:crypto";

import { probeInputHash } from "@portalai/core/utils";
import type {
  DiscoverColumnsResult,
  PreviewEndpointPageRequestBody,
  PreviewEndpointPageResponse,
  ProbeEndpointDraftRequestBody,
} from "@portalai/core/contracts";

import { ApiCode } from "../../constants/api-codes.constants.js";
import {
  ConnectorAdapter,
  DiscoveredColumn,
  DiscoveredEntity,
  EntityDataQuery,
  EntityDataResult,
  SyncEligibility,
  SyncInstanceOptions,
  SyncInstanceResult,
  TestConnectionParams,
  TestConnectionResult,
} from "../adapter.interface.js";
import { ApiError } from "../../services/http.service.js";
import { DbService } from "../../services/db.service.js";
import type { PermissionSet } from "../../services/permission-set.js";
import { importModeQueryRows } from "../../utils/adapter.util.js";
import { createLogger } from "../../utils/logger.util.js";
import type {
  ApiClassifierCandidate,
  ColumnDefinitionCatalogEntry,
  ColumnDefinitionClassifier,
} from "./classifier.types.js";
import { applyAuth } from "./auth.util.js";
import { loadCredentials } from "./credentials.util.js";
import { fetchJson } from "./fetch.util.js";
import {
  fetchFirstPage,
  fetchOnePage,
  streamFetchOnePage,
} from "./fetch-first-page.util.js";
import { INTERACTIVE_RETRY_POLICY } from "./retry.util.js";
import {
  inferColumns,
  MAX_RECORDS_SCANNED,
  MAX_SAMPLES_PER_COLUMN,
} from "./inference.util.js";
import { wireMethod } from "./graphql-request.util.js";
import {
  PageBudget,
  resolveIterator,
  reconstructPagination,
} from "./pagination/index.js";
import {
  applyTemplate,
  applyTemplateToConfig,
  type TemplateVariables,
} from "./template.util.js";
import { ProbeCache } from "./probe-cache.util.js";
import { loadColumnOrgUnits } from "../../utils/resolve-columns.util.js";
import type { ApiEndpoint } from "../../db/repositories/api-endpoints.repository.js";
import { SystemUtilities } from "../../utils/system.util.js";
import { NormalizationService } from "../../services/normalization.service.js";
import { wideTableStatementCache } from "../../services/wide-table-statement.cache.js";
import { stripNulDeep } from "../../utils/nul-character.util.js";
import {
  projectToWideRow,
  buildMappingsForProjection,
} from "../../services/wide-table-projection.util.js";
import { eq } from "drizzle-orm";
import { fieldMappings } from "../../db/schema/index.js";

const logger = createLogger({ module: "rest-api-adapter" });

// ── Pure helpers (exported for unit testing) ──────────────────────────

/**
 * Resolve a dotted path against a JSON body. Empty string returns the
 * body itself. Throws REST_API_RECORDS_PATH_NOT_FOUND when any segment
 * doesn't exist on its parent.
 */
export function walkRecordsPath(body: unknown, path: string): unknown {
  if (path === "") return body;
  const segments = path.split(".");
  let current: unknown = body;
  for (const seg of segments) {
    if (current == null || typeof current !== "object") {
      throw new ApiError(
        502,
        ApiCode.REST_API_RECORDS_PATH_NOT_FOUND,
        `recordsPath segment "${seg}" of "${path}" doesn't exist on parent`,
        { path, segment: seg }
      );
    }
    current = (current as Record<string, unknown>)[seg];
    if (current === undefined) {
      throw new ApiError(
        502,
        ApiCode.REST_API_RECORDS_PATH_NOT_FOUND,
        `recordsPath segment "${seg}" of "${path}" is undefined`,
        { path, segment: seg }
      );
    }
  }
  return current;
}

/** Throws REST_API_RECORDS_PATH_NOT_ARRAY when the resolved value isn't an array. */
export function assertRecordsArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ApiError(
      502,
      ApiCode.REST_API_RECORDS_PATH_NOT_ARRAY,
      `recordsPath "${path}" resolved to ${typeof value}, expected array`,
      { path, observedType: typeof value }
    );
  }
  return value;
}

/**
 * Join baseUrl + path, append queryParams (preserving any present in
 * the path). Trims trailing slash on baseUrl; ensures leading slash on
 * path; never double-slashes the join.
 */
export function buildUrl(
  baseUrl: string,
  path: string,
  queryParams?: Record<string, string>
): string {
  const base = baseUrl.replace(/\/+$/, "");
  const tail = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${base}${tail}`);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams))
      url.searchParams.set(k, v);
  }
  return url.toString();
}

/**
 * Compute the per-record `sourceId` for upsert.
 * - `idField` set: coerce record[idField] to string; missing/null
 *   falls back to synthetic to avoid clobbering.
 * - `idField` unset: synthetic `api:<generationKey>:<index>`. Every
 *   *sync* produces a fresh generation, which yields a full replacement
 *   diff (all prior deleted + all current created) by design.
 *
 * `generationKey` used to be `runStartedAt`, which is re-minted on every
 * BullMQ **attempt** — so a retried sync shared no source ids with the
 * attempt it was retrying and inserted a second full copy of the dataset
 * instead of converging (#439; observed 714,960 live rows for a 397,960
 * -feature source, which then overflowed the stack in #436). The caller
 * now passes the job id, which is stable across attempts of one sync.
 *
 * Full replacement per sync is unchanged and still intentional; whether
 * that is the right semantic for a keyless endpoint is #442's question.
 */
/** #1164: matches `deriveSourceId`'s synthetic `api:<generationKey>:<index>`. */
export const SYNTHETIC_SOURCE_ID_PATTERN = "^api:[^:]+:[0-9]+$";

export function deriveSourceId(
  record: Record<string, unknown>,
  idField: string | null | undefined,
  generationKey: string,
  index: number
): string {
  if (idField) {
    const raw = record[idField];
    if (raw !== null && raw !== undefined && raw !== "") return String(raw);
  }
  return `api:${generationKey}:${index}`;
}

// ── Adapter implementation ────────────────────────────────────────────

async function discoverEntities(
  instance: ConnectorInstance
): Promise<DiscoveredEntity[]> {
  const endpoints = await DbService.repository.apiEndpoints.findByInstance(
    instance.id
  );
  return endpoints.map(({ entity }) => ({
    key: entity.key,
    label: entity.label,
  }));
}

async function assertSyncEligibility(
  instance: ConnectorInstance
): Promise<SyncEligibility> {
  const endpoints = await DbService.repository.apiEndpoints.findByInstance(
    instance.id
  );
  if (endpoints.length === 0) {
    return {
      ok: false,
      reasonCode: ApiCode.REST_API_NO_ENDPOINTS_CONFIGURED,
      reason: "Add at least one endpoint before syncing",
    };
  }
  const auth = readAuth(instance);
  if (auth.mode !== "none") {
    const credentials = loadCredentials(instance);
    if (credentials === null || credentials.mode === "none") {
      return {
        ok: false,
        reasonCode: ApiCode.REST_API_MISSING_CREDENTIALS,
        reason: `Add ${auth.mode} credentials before syncing`,
      };
    }
  }
  return { ok: true };
}

async function syncInstance(
  instance: ConnectorInstance,
  userId: string,
  opts?: SyncInstanceOptions
): Promise<SyncInstanceResult> {
  const progress = opts?.progress;
  const runStartedAt = Date.now();
  // #439: identity generation is keyed by the job, not the attempt, so a
  // BullMQ retry updates the previous attempt's rows in place. Falls back
  // to `runStartedAt` for direct invocations (unit tests), which have no
  // job and no retry to converge with.
  const generationKey = opts?.jobId ?? String(runStartedAt);
  progress?.({ percent: 0 });

  const endpoints = await DbService.repository.apiEndpoints.findByInstance(
    instance.id
  );
  if (endpoints.length === 0) {
    throw new ApiError(
      409,
      ApiCode.REST_API_NO_ENDPOINTS_CONFIGURED,
      `No endpoints configured for instance ${instance.id}`
    );
  }

  const baseUrl = readBaseUrl(instance);
  const auth = readAuth(instance);
  const credentials = loadCredentials(instance);
  let totalCreated = 0;
  let totalUpdated = 0;
  let totalUnchanged = 0;
  let totalDeleted = 0;
  let totalGeometryRepaired = 0;
  let totalGeometryRejected = 0;
  const geometryRejectedSample: string[] = [];
  // #441/#456: set when any endpoint's reap cascade degraded. Sticky across
  // endpoints — one stale mirror is the whole run's mirror being stale.
  let mirrorDegraded = false;
  const truncations: SyncTruncation[] = [];
  // #805: U+0000 stripped from records across every endpoint.
  let totalNulStrippedValues = 0;
  // #1308: rows whose source id repeated within the run, and where.
  let totalRepeated = 0;
  const repeatedSourceIds: RepeatedSourceIds[] = [];

  // #458 (replaces the #94 asymptotic page curve): progress during the
  // endpoint loop is a cumulative RECORD count, never a synthetic percent.
  // The curve saturated at 90% from ~page 120 regardless of data volume —
  // a confidently-wrong number that misdirected #435. `processedBase`
  // carries completed endpoints' records so a multi-endpoint sync reports
  // one monotonic count across the whole run.
  //
  // The denominator, when knowable, comes from the totalCount pre-flight:
  // a sum makes sense only when EVERY endpoint yields a count, so the
  // probes are skipped outright unless all endpoints configure one (and
  // there's no reporter to feed without `progress`).
  const grandTotal =
    progress && endpoints.every((e) => e.config.totalCount != null)
      ? await probeGrandTotal(endpoints, baseUrl, auth, credentials)
      : undefined;
  let processedBase = 0;
  for (let i = 0; i < endpoints.length; i++) {
    const endpoint = endpoints[i];
    let endpointProcessed = 0;

    const counts = await syncOneEndpoint(
      endpoint,
      instance,
      baseUrl,
      auth,
      credentials,
      userId,
      runStartedAt,
      generationKey,
      progress
        ? (recordsProcessed: number) => {
            endpointProcessed = recordsProcessed;
            progress({
              processed: processedBase + recordsProcessed,
              ...(grandTotal !== undefined ? { total: grandTotal } : {}),
            });
          }
        : undefined
    );
    processedBase += endpointProcessed;
    totalCreated += counts.created;
    totalUpdated += counts.updated;
    totalUnchanged += counts.unchanged;
    totalDeleted += counts.deleted;
    totalGeometryRepaired += counts.geometryRepaired;
    totalGeometryRejected += counts.geometryRejected;
    if (counts.mirrorDegraded) mirrorDegraded = true;
    if (counts.truncation) truncations.push(counts.truncation);
    totalNulStrippedValues += counts.nulStrippedValues;
    totalRepeated += counts.repeated;
    const idField = endpoint.config.idField;
    if (counts.repeated > 0 && idField) {
      repeatedSourceIds.push({
        connectorEntityId: endpoint.entity.id,
        entityLabel: endpoint.entity.label,
        idField,
        repeated: counts.repeated,
        fetched: counts.fetched,
      });
    }
    for (const sid of counts.geometryRejectedSample) {
      if (geometryRejectedSample.length < GEOMETRY_REJECTED_SAMPLE_CAP) {
        geometryRejectedSample.push(sid);
      }
    }
  }

  await DbService.repository.connectorInstances.update(instance.id, {
    lastSyncAt: Date.now(),
    lastErrorMessage: null,
    // #1164: this run's truncations, or null to clear an earlier one.
    lastSyncTruncation: truncations.length > 0 ? truncations : null,
    updatedBy: userId,
  });
  progress?.({ percent: 100 });

  logger.info(
    {
      event: "rest-api.sync.completed",
      connectorInstanceId: instance.id,
      runStartedAt,
      recordCounts: {
        created: totalCreated,
        updated: totalUpdated,
        unchanged: totalUnchanged,
        deleted: totalDeleted,
        repeated: totalRepeated,
      },
      mirrorDegraded,
    },
    "REST API sync completed"
  );

  return {
    recordCounts: {
      created: totalCreated,
      updated: totalUpdated,
      unchanged: totalUnchanged,
      deleted: totalDeleted,
      repeated: totalRepeated,
    },
    ...(mirrorDegraded ? { mirrorDegraded: true as const } : {}),
    ...(truncations.length > 0 ? { truncated: truncations } : {}),
    ...(repeatedSourceIds.length > 0 ? { repeatedSourceIds } : {}),
    ...(totalNulStrippedValues > 0
      ? { nulStrippedValues: totalNulStrippedValues }
      : {}),
    ...(totalGeometryRepaired > 0 || totalGeometryRejected > 0
      ? {
          geometry: {
            repaired: totalGeometryRepaired,
            rejected: totalGeometryRejected,
            rejectedSample: geometryRejectedSample,
          },
        }
      : {}),
  };
}

/**
 * #458: best-effort count pre-flight. Re-requests each endpoint once with
 * its `totalCount.queryParams` merged over the endpoint's own (probe wins)
 * and reads an integer from the dotted `responsePath`. Returns the summed
 * total, or `undefined` when any endpoint's probe fails — an unknown total
 * renders as a count with an indeterminate bar, which is strictly better
 * than a wrong percent, so nothing here ever throws or retries.
 *
 * Template variables ({{cursor}}, {{pageNumber}}) take the first page's
 * values (#808), so the count request is page 1's request with the probe's
 * overrides. Sent raw, they went upstream as literal braces, which could
 * return a wrong count rather than none; the query-params table is the first
 * UI that can set them.
 */
async function probeGrandTotal(
  endpoints: ApiEndpoint[],
  baseUrl: string,
  auth: ApiAuthConfig,
  credentials: ApiCredentials | null
): Promise<number | undefined> {
  const counts = await Promise.all(
    endpoints.map((endpoint) =>
      fetchEndpointTotalCount(endpoint, baseUrl, auth, credentials)
    )
  );
  if (counts.some((c) => c === undefined)) return undefined;
  const sum = (counts as number[]).reduce((a, b) => a + b, 0);
  // A zero-record total renders no useful fraction (and the progress-detail
  // contract requires a positive total) — report unknown instead.
  return sum > 0 ? sum : undefined;
}

async function fetchEndpointTotalCount(
  endpoint: ApiEndpoint,
  baseUrl: string,
  auth: ApiAuthConfig,
  credentials: ApiCredentials | null
): Promise<number | undefined> {
  const probe = endpoint.config.totalCount;
  if (!probe) return undefined;
  try {
    // #808: the probe is the first page's request, so its params, headers
    // and body take the first page's template values, as a page fetch does.
    // Raw, a `{{pageNumber}}` param went upstream as literal text.
    const pagination = reconstructPagination(
      endpoint.config.pagination,
      (endpoint.config.paginationConfig as Record<string, unknown> | null) ??
        null
    );
    const vars: TemplateVariables = {
      cursor: "",
      pageNumber: "startPage" in pagination ? pagination.startPage : 1,
    };
    const requestUrl = buildUrl(
      baseUrl,
      endpoint.config.path,
      applyTemplateToConfig(
        {
          ...((endpoint.config.queryParams as Record<string, string> | null) ??
            {}),
          ...probe.queryParams,
        },
        vars
      )
    );
    const headers = endpoint.config.headers
      ? applyTemplateToConfig(
          endpoint.config.headers as Record<string, string>,
          vars
        )
      : undefined;
    const body = endpoint.config.bodyTemplate
      ? applyTemplate(endpoint.config.bodyTemplate, vars)
      : undefined;
    const baseInit: RequestInit = {
      // A GraphQL endpoint has no count probe (core refuses it, #1164).
      method: wireMethod(endpoint.config.method as ApiEndpointMethod),
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      ...(body !== undefined ? { body } : {}),
    };
    const { url, init } = applyAuth(requestUrl, baseInit, auth, credentials);
    const result = await fetchJson(url, init);
    const raw = walkRecordsPath(result.body, probe.responsePath);
    // Accept a number or a numeric string — never coerce null/"" (Number()
    // maps both to 0, which would fabricate a zero count).
    const count =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : NaN;
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(
        `responsePath "${probe.responsePath}" resolved to a non-count value`
      );
    }
    return count;
  } catch (err) {
    logger.warn(
      {
        event: "rest-api.sync.count-preflight-failed",
        connectorEntityId: endpoint.entity.id,
        responsePath: probe.responsePath,
        err,
      },
      "Count pre-flight failed — sync proceeds with an unknown total"
    );
    return undefined;
  }
}

async function syncOneEndpoint(
  endpoint: ApiEndpoint,
  instance: ConnectorInstance,
  baseUrl: string,
  auth: ApiAuthConfig,
  credentials: ApiCredentials | null,
  userId: string,
  runStartedAt: number,
  /** Job-scoped identity generation for synthetic source ids (#439). */
  generationKey: string,
  // Progress reporter (#458). Called with the cumulative count of records
  // processed for THIS endpoint: once per page on the buffered path, and at
  // least every `STREAM_PROGRESS_EVERY` records (plus once after the drain)
  // on the streaming path. The caller lifts it onto the run-wide count.
  reportProcessed?: (recordsProcessed: number) => void
): Promise<{
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
  /** #1308: rows whose source id repeated an earlier row of this run. */
  repeated: number;
  /** #1308: object rows handed to the writer (every bucket above but deleted). */
  fetched: number;
  geometryRepaired: number;
  geometryRejected: number;
  geometryRejectedSample: string[];
  /** #441/#456: this endpoint's reap cascade degraded rather than throwing. */
  mirrorDegraded: boolean;
  /** #805: strings whose U+0000 was stripped before the write. */
  nulStrippedValues: number;
  /** #1164: set when a user limit stopped this endpoint with more upstream. */
  truncation: SyncTruncation | null;
}> {
  const pagination = reconstructPagination(
    endpoint.config.pagination,
    (endpoint.config.paginationConfig as Record<string, unknown> | null) ?? null
  );
  // #1164 code review: a repeated page is only certain when records carry
  // an id; keyless rows (zero-filled buckets) can legitimately repeat.
  const iterator = resolveIterator(pagination, {
    detectRepeatedPages: !!endpoint.config.idField,
  });

  // `counts` is a mutable bag so the batch writer (shared with the
  // slice-4 streaming branch) can mutate counters through the same
  // reference instead of returning + accumulating.
  // `recordIndex` is global across all pages so synthetic source ids
  // stay unique for an endpoint that paginates without an `idField`.
  const counts = {
    created: 0,
    updated: 0,
    unchanged: 0,
    repeated: 0,
    recordIndex: 0,
    geometryRepaired: 0,
    geometryRejected: 0,
    geometryRejectedSample: [] as string[],
    nulStrippedValues: 0,
  };

  // Pre-fetch field mappings + the wide-table statement once per
  // endpoint so the inner loop can normalize + project each record
  // into the matching `er__<id>` row without hitting the DB twice.
  // When `stmt.columns.length === 0` the entity has no live wide-table
  // columns yet (workflow committed without column drafts) — skip the
  // wide-table writes; the field-mapping route's reconciler picks
  // them up later.
  //
  // Setup is wrapped so a failure here (bad join, stale statement
  // cache, etc.) degrades to a sync that still writes entity_records
  // but skips the wide-table mirror. Without this guard, a setup
  // error would fail the whole connector_sync job before the upstream
  // fetch even happens — historically the source of an opaque
  // "Cannot read properties of null (reading 'constructor')" failure
  // when the field-mappings leftJoin returned a hollow columnDefinition.
  let mappingsForNormalize: unknown = [];
  let wideProjection: ReadonlyMap<string, string> | null = null;
  try {
    mappingsForNormalize = await DbService.repository.fieldMappings.findMany(
      eq(fieldMappings.connectorEntityId, endpoint.entity.id),
      { include: ["columnDefinition"] }
    );
    const wideStmt = await wideTableStatementCache.get(endpoint.entity.id);
    wideProjection =
      wideStmt.columns.length > 0
        ? buildMappingsForProjection(wideStmt.columns)
        : null;
  } catch (err) {
    logger.error(
      {
        event: "rest-api.sync.wide-table-setup-failed",
        connectorEntityId: endpoint.entity.id,
        err,
      },
      "Wide-table mirror setup failed — sync continues but the mirror is skipped"
    );
    mappingsForNormalize = [];
    wideProjection = null;
  }

  const ctx: UpsertContext = {
    endpoint,
    instance,
    runStartedAt,
    generationKey,
    userId,
    mappingsForNormalize,
    wideProjection,
    counts,
  };

  // #440: records are buffered and written in batches. `flush()` MUST run
  // before the watermark reap below — an unflushed record would have no
  // advanced `syncedAt` and the reaper would soft-delete it.
  const writer = createSyncRecordWriter(ctx);
  // #1164: the user's page / record limits and the platform ceiling, for
  // both paths. A truncated endpoint skips its reap below.
  const budget = new PageBudget({
    strategy: pagination.strategy,
    maxPages: "maxPages" in pagination ? pagination.maxPages : undefined,
    maxRecords: pagination.maxRecords,
  });
  if (isStreamingEligible(endpoint)) {
    const streamStartedAt = Date.now();
    budget.admitPage();
    const page = await streamFetchOnePage(endpoint, baseUrl, auth, credentials);
    try {
      for await (const record of page.recordsStream) {
        // Leaving the loop returns the stream, which stops reading the body.
        if (!budget.admitRecord()) break;
        await writer.add(record);
        // #458: a single streamed page used to report only at start + drain,
        // so a 400K-record stream showed no motion. `counts.recordIndex` is
        // mutated by the shared writer — read it, don't keep a local count.
        if (counts.recordIndex % STREAM_PROGRESS_EVERY === 0) {
          reportProcessed?.(counts.recordIndex);
        }
      }
      await writer.flush();
    } finally {
      logger.info(
        {
          event: "rest-api.sync.stream-page",
          connectorInstanceId: instance.id,
          connectorEntityId: endpoint.entity.id,
          recordsEmitted: counts.recordIndex,
          bytesObserved: page.recordsStream.getBytesObserved(),
          durationMs: Date.now() - streamStartedAt,
        },
        "Streaming page drained"
      );
    }
    reportProcessed?.(counts.recordIndex);
  } else {
    let next = await iterator.next();
    while (!next.done) {
      if (!budget.admitPage()) {
        // #1164 code review: a page/offset strategy only learns its end from
        // the next page, so an upstream that ends exactly at the limit still
        // offers one. Peek it; an empty page means nothing was cut short.
        // A peek that fails leaves the run truncated (it reaps less), so it
        // never waits out a rate limit (#1310).
        if (budget.stoppedAtLimitBoundary) {
          const peek = await fetchOnePage(
            endpoint,
            baseUrl,
            auth,
            credentials,
            pagination,
            next.value,
            { retryPolicy: INTERACTIVE_RETRY_POLICY }
          ).catch(() => null);
          if (peek && peek.records.length === 0) budget.reachedEnd();
        }
        break;
      }
      const fetched = await fetchOnePage(
        endpoint,
        baseUrl,
        auth,
        credentials,
        pagination,
        next.value
      );

      for (const record of budget.take(fetched.records)) {
        await writer.add(record);
      }

      reportProcessed?.(counts.recordIndex);
      // A page cut at maxRecords ends the endpoint here.
      if (budget.stopped) break;
      next = await iterator.next(fetched);
    }
    await writer.flush();
  }

  // #1164: a run stopped at a user limit never saw the keyed records past
  // it, so it can't prove they're gone upstream: keep them. Synthetic ids
  // (no idField) are minted per run, so earlier runs' copies can never be
  // seen again; they're still reaped, or every truncated run would add one
  // (code review).
  const truncation = budget.truncation(endpoint.entity);
  if (truncation) {
    logger.info(
      {
        event: "rest-api.sync.reap-skipped",
        connectorInstanceId: instance.id,
        connectorEntityId: endpoint.entity.id,
        limit: truncation.limit,
        value: truncation.value,
        pagesFetched: truncation.pagesFetched,
        recordsImported: truncation.recordsImported,
      },
      "Sync stopped at a user limit; keyed records past it are kept"
    );
    const reapedSynthetic =
      await DbService.repository.entityRecords.softDeleteBeforeWatermark(
        endpoint.entity.id,
        runStartedAt,
        userId,
        undefined,
        { sourceIdPattern: SYNTHETIC_SOURCE_ID_PATTERN }
      );
    const truncatedCascade =
      reapedSynthetic.length > 0
        ? await DbService.repository.wideTable.markDeletedFromRecordsBestEffort(
            endpoint.entity.id
          )
        : { degraded: false };
    return {
      created: counts.created,
      updated: counts.updated,
      unchanged: counts.unchanged,
      deleted: reapedSynthetic.length,
      repeated: counts.repeated,
      fetched: fetchedRows(counts),
      mirrorDegraded: truncatedCascade.degraded,
      geometryRepaired: counts.geometryRepaired,
      geometryRejected: counts.geometryRejected,
      geometryRejectedSample: counts.geometryRejectedSample,
      nulStrippedValues: counts.nulStrippedValues,
      truncation,
    };
  }

  // Watermark reap runs once per endpoint, AFTER all pages have synced.
  const reaped =
    await DbService.repository.entityRecords.softDeleteBeforeWatermark(
      endpoint.entity.id,
      runStartedAt,
      userId
    );
  // #327: soft-deleting the transactional rows doesn't touch the wide table
  // (soft-delete is an UPDATE, so the ON DELETE CASCADE never fires). Hard-
  // delete the reaped rows' `er__<id>` rows too — otherwise every re-sync of a
  // synthetic-sourceId connector orphans them and the wide table grows
  // unbounded. Mirrors the Google Sheets / Excel / layout-plan adapters.
  // Best-effort (#441/#456): this used to throw, which reported a sync that
  // had written all 397,960 of its records as `failed`. Every other
  // wide-table write on this path already degrades; this was the one that
  // did not. The staleness rides out on `mirrorDegraded` instead.
  const cascade =
    await DbService.repository.wideTable.markDeletedFromRecordsBestEffort(
      endpoint.entity.id
    );

  return {
    created: counts.created,
    updated: counts.updated,
    unchanged: counts.unchanged,
    deleted: reaped.length,
    repeated: counts.repeated,
    fetched: fetchedRows(counts),
    mirrorDegraded: cascade.degraded,
    geometryRepaired: counts.geometryRepaired,
    geometryRejected: counts.geometryRejected,
    geometryRejectedSample: counts.geometryRejectedSample,
    nulStrippedValues: counts.nulStrippedValues,
    truncation: null,
  };
}

/**
 * Eligibility predicate for the streaming JSON parse path. True when:
 *   - The endpoint's pagination strategy is `"none"` — paginated
 *     responses already keep memory bounded per page; the streaming
 *     primitive only wraps the single-shot case.
 *   - The endpoint's `transform` is empty — JSONata expressions need
 *     the whole document in memory; the streaming path is records-path
 *     only.
 *
 * Anything that returns `false` here flows through the existing
 * buffered iterator path in `syncOneEndpoint`, unchanged.
 */
export function isStreamingEligible(endpoint: ApiEndpoint): boolean {
  const transform = (endpoint.config.transform ?? "").trim();
  // #1164: a GraphQL response is checked for `errors` as a whole body.
  return (
    endpoint.config.method !== "GRAPHQL" &&
    endpoint.config.pagination === "none" &&
    transform.length === 0
  );
}

/**
 * Per-record sync state shared by the buffered iterator loop in
 * `syncOneEndpoint` and the slice-4 streaming branch. Counters live
 * in a mutable bag so both call sites mutate through the same
 * reference without threading return values back through hot-path
 * iteration.
 */
export interface UpsertContext {
  endpoint: ApiEndpoint;
  instance: ConnectorInstance;
  runStartedAt: number;
  /**
   * Identity generation for synthetic source ids — the job id, so it is
   * stable across BullMQ attempts of one sync (#439). Distinct from
   * `runStartedAt`, which is the watermark and *must* stay per-attempt so
   * the reaper only spares rows this attempt touched.
   */
  generationKey: string;
  userId: string;
  /**
   * Field mappings + their column-definition joins, pre-fetched once
   * per endpoint. Passed through `NormalizationService` for wide-table
   * mirroring; the helper doesn't inspect the shape.
   */
  mappingsForNormalize: unknown;
  /**
   * `null` when the entity has no live wide-table columns (workflow
   * committed without column drafts, or the cache lookup failed).
   * In that case the wide-table mirror is skipped — `entity_records`
   * still receives the write.
   */
  wideProjection: ReadonlyMap<string, string> | null;
  counts: {
    created: number;
    updated: number;
    unchanged: number;
    /** #1308: rows whose source id repeated an earlier row of this run. */
    repeated: number;
    recordIndex: number;
    /** #316: geometry audit tallies accumulated across the endpoint. */
    geometryRepaired: number;
    geometryRejected: number;
    geometryRejectedSample: string[];
    /** #805: strings whose U+0000 was stripped before the write. */
    nulStrippedValues: number;
  };
}

/**
 * A record ready for `entity_records`: a plain top-level object (a
 * null-prototype one makes Drizzle's `is(v, SQL)` throw) with U+0000
 * stripped from every key and string, since no Postgres jsonb value can
 * store one and a single stray byte used to fail the whole sync (#805).
 * Runs before `deriveSourceId` and `checksumRecord`, so the id and checksum
 * are those of the stored data and an unchanged remote record stays
 * `unchanged` across syncs. `stripNulDeep` copies into plain objects, so a
 * stripped sub-object loses a null prototype too.
 */
function toStorableRecord(
  record: object,
  ctx: UpsertContext
): Record<string, unknown> {
  const { value, stripped } = stripNulDeep(record);
  ctx.counts.nulStrippedValues += stripped;
  return { ...(value as Record<string, unknown>) };
}

/** Cap on the number of rejected geometry sourceIds surfaced (bounded growth). */
const GEOMETRY_REJECTED_SAMPLE_CAP = 20;

// #458: streaming progress cadence — report cumulative records at least
// this often while a stream drains. Matches the order of magnitude of the
// buffered path's per-page reports (one DB write + Redis publish each).
const STREAM_PROGRESS_EVERY = 1000;

/**
 * Records buffered before a flush (#440). Matches the repositories'
 * `BULK_CHUNK_SIZE`, so one buffered batch is one statement per primitive
 * rather than a chunk boundary landing mid-batch.
 *
 * Flushing on a record count rather than on a page boundary keeps the
 * streaming branch's memory bounded by the buffer instead of by whatever
 * page size the upstream happens to serve.
 */
export const SYNC_WRITE_BATCH_SIZE = 1000;

/** One buffered record, with its identity and checksum already derived. */
interface PendingRecord {
  sourceId: string;
  checksum: string;
  recordObj: Record<string, unknown>;
}

export interface SyncRecordWriter {
  /** Buffer one upstream record; flushes automatically at the batch size. */
  add(record: unknown): Promise<void>;
  /** Flush the remainder. MUST be called before the watermark reap. */
  flush(): Promise<void>;
}

/**
 * Batched replacement for the old per-record write path (#440).
 *
 * The per-record path cost 3–4 sequential round-trips each: a change-detection
 * read, an upsert or a watermark bump, a wide-row mirror, and the geometry
 * audit inside it. On a ~400K-record layer that is ~1.2M round-trips, and the
 * read degraded quadratically once statistics went stale (36ms/record vs
 * 0.45ms). This buffers records and does one bulk read, in-memory
 * classification, and one bulk write per batch — the shape
 * `record-import.util.ts`'s `flushBatch` already uses.
 *
 * Deliberately behaviour-preserving for now: unchanged records still get their
 * wide-row mirror re-upserted, exactly as the per-record path did. Removing
 * that no-op work is the next slice, so a reviewer can check "same tallies,
 * fewer statements" without also reasoning about skipped work.
 *
 * Identity and checksum are derived at `add` time, not at flush time, so
 * `recordIndex` advances in upstream order and synthetic source ids stay
 * aligned with the per-record path.
 */
/** #1308: object rows handed to the writer; every write bucket adds up to it. */
function fetchedRows(c: {
  created: number;
  updated: number;
  unchanged: number;
  repeated: number;
}): number {
  return c.created + c.updated + c.unchanged + c.repeated;
}

/**
 * One record per source id, the last occurrence winning. An upstream that
 * repeats an id within a batch (or two ids that only differ by a stripped
 * U+0000, #805) would otherwise make one `INSERT … ON CONFLICT` touch the
 * same row twice, which Postgres refuses (SQLSTATE 21000), failing the whole
 * sync. `dropped` is how many rows the merge removed: #1308 counts them as
 * repeated. Ids repeated across batches are counted by `flush()`, from the
 * stored row's `syncedAt`.
 */
function lastPerSourceId(batch: PendingRecord[]): {
  rows: PendingRecord[];
  dropped: number;
} {
  const bySourceId = new Map<string, PendingRecord>();
  for (const p of batch) bySourceId.set(p.sourceId, p);
  if (bySourceId.size === batch.length) return { rows: batch, dropped: 0 };
  const dropped = batch.length - bySourceId.size;
  logger.warn(
    { event: "rest-api.sync.duplicate-source-ids", duplicates: dropped },
    "Upstream repeated source ids within a batch; keeping the last record for each"
  );
  return { rows: [...bySourceId.values()], dropped };
}

export function createSyncRecordWriter(ctx: UpsertContext): SyncRecordWriter {
  let pending: PendingRecord[] = [];

  async function flush(): Promise<void> {
    if (pending.length === 0) return;
    const { rows: batch, dropped } = lastPerSourceId(pending);
    pending = [];
    ctx.counts.repeated += dropped;

    const existing =
      await DbService.repository.entityRecords.findBySourceIdsForSync(
        ctx.endpoint.entity.id,
        batch.map((p) => p.sourceId)
      );
    const priorBySourceId = new Map(existing.map((r) => [r.sourceId, r]));

    const changed: EntityRecordInsertLike[] = [];
    const unchangedIds: string[] = [];
    /** Unchanged records, keyed by row id, in case a backfill needs them. */
    const unchangedByRecordId = new Map<string, PendingRecord>();
    /** Changed rows always mirror — their projected values are what changed. */
    const mirror: Array<{ recordId: string; p: PendingRecord }> = [];

    for (const p of batch) {
      const prior = priorBySourceId.get(p.sourceId);
      // #1308: this run already wrote (or kept) this source id in an earlier
      // batch, so the row repeats one fetched before. Last wins: write it if
      // it differs, skip it if it doesn't (its syncedAt is already this run's).
      const repeated =
        prior !== undefined && prior.syncedAt === ctx.runStartedAt;
      if (repeated) ctx.counts.repeated++;
      if (repeated && prior.checksum === p.checksum) continue;
      if (!repeated && prior && prior.checksum === p.checksum) {
        unchangedIds.push(prior.id);
        unchangedByRecordId.set(prior.id, p);
        ctx.counts.unchanged++;
        continue;
      }
      const rowId = prior?.id ?? SystemUtilities.id.v4.generate();
      changed.push({
        id: rowId,
        organizationId: ctx.instance.organizationId,
        connectorEntityId: ctx.endpoint.entity.id,
        sourceId: p.sourceId,
        data: p.recordObj,
        checksum: p.checksum,
        syncedAt: ctx.runStartedAt,
        origin: "sync",
        isValid: true,
        validationErrors: null,
        created: prior?.created ?? Date.now(),
        // #731: the record's audit stamp (kept on update), not a permission object.
        createdBy: prior?.createdBy ?? ctx.userId,
        updated: Date.now(),
        updatedBy: ctx.userId,
        deleted: null,
        deletedBy: null,
      });
      mirror.push({ recordId: rowId, p });
      if (repeated) {
        // An earlier batch left this row unchanged (re-stamped it without
        // rewriting it, so its updated predates the run) and this repeat
        // changes it: the stored record changed, so that row counts as
        // updated, not unchanged. Once rewritten, a later repeat moves nothing.
        if ((prior.updated ?? 0) < ctx.runStartedAt) {
          ctx.counts.unchanged--;
          ctx.counts.updated++;
        }
        continue;
      }
      if (prior) ctx.counts.updated++;
      else ctx.counts.created++;
    }

    if (changed.length > 0) {
      await DbService.transaction(async (tx) => {
        await DbService.repository.entityRecords.upsertManyBySourceId(
          changed as never,
          tx
        );
      });
    }

    if (unchangedIds.length > 0) {
      await DbService.repository.entityRecords.bulkUpdateSyncedAt(
        unchangedIds,
        ctx.runStartedAt
      );

      // #440: an unchanged record's wide row is already correct, so
      // re-projecting and re-upserting it — and re-running the geometry audit
      // inside that upsert — is pure waste. The per-record path did it anyway
      // to backfill rows missing from the mirror. One anti-join finds those
      // directly instead of paying ~398,000 speculative upserts per sync.
      //
      // Guarded for the same reason `mirrorBatchToWideTable` is: the wide
      // table is a best-effort mirror and must never fail a sync whose
      // `entity_records` writes succeeded. This probe was unguarded when first
      // written, and the #440 smoke walk caught it — with the wide table
      // renamed away, every per-batch mirror degraded gracefully and then this
      // read threw and killed the run, which is precisely the regression the
      // mirror's best-effort contract exists to prevent.
      if (ctx.wideProjection) {
        try {
          const missing =
            await DbService.repository.wideTable.selectMissingWideRowIds(
              ctx.endpoint.entity.id,
              unchangedIds
            );
          for (const recordId of missing) {
            const p = unchangedByRecordId.get(recordId);
            if (p) mirror.push({ recordId, p });
          }
        } catch (err) {
          logger.error(
            {
              event: "rest-api.sync.wide-table-backfill-probe-failed",
              connectorEntityId: ctx.endpoint.entity.id,
              batchSize: unchangedIds.length,
              err,
            },
            "Missing-wide-row probe failed for batch — entity_records rows are intact; the next reconcile will backfill"
          );
        }
      }
    }

    if (ctx.wideProjection && mirror.length > 0) {
      await mirrorBatchToWideTable(mirror, ctx);
    }
  }

  return {
    async add(record: unknown): Promise<void> {
      if (record === null || typeof record !== "object") {
        ctx.counts.recordIndex++;
        return;
      }
      // Same defensive prototype normalization as the per-record path: a
      // null-prototype sub-object makes Drizzle's `is(v, SQL)` throw.
      const recordObj = toStorableRecord(record, ctx);
      const sourceId = deriveSourceId(
        recordObj,
        ctx.endpoint.config.idField,
        ctx.generationKey,
        ctx.counts.recordIndex
      );
      ctx.counts.recordIndex++;
      pending.push({
        sourceId,
        checksum: checksumRecord(recordObj),
        recordObj,
      });
      if (pending.length >= SYNC_WRITE_BATCH_SIZE) await flush();
    },
    flush,
  };
}

/** Row shape handed to `upsertManyBySourceId`; matches `EntityRecordInsert`. */
type EntityRecordInsertLike = Record<string, unknown>;

/**
 * Mirror a whole batch into the wide table in one `upsertMany` (#440).
 *
 * Best-effort, as the per-record mirror was: a failure leaves the
 * `entity_records` rows intact and the next reconcile backfills. Batching
 * widens the blast radius of one bad row from its own mirror to its batch's
 * mirror — accepted, and the reason the log records the batch's size and
 * source-id range rather than a single id.
 */
async function mirrorBatchToWideTable(
  mirror: Array<{ recordId: string; p: PendingRecord }>,
  ctx: UpsertContext
): Promise<void> {
  try {
    const rows = mirror.map(({ recordId, p }) => {
      const normalized = NormalizationService.normalizeWithMappings(
        ctx.mappingsForNormalize as never,
        p.recordObj
      );
      return projectToWideRow(
        {
          id: recordId,
          organizationId: ctx.instance.organizationId,
          sourceId: p.sourceId,
          syncedAt: ctx.runStartedAt,
          isValid: normalized.isValid,
          normalizedData: normalized.normalizedData,
        },
        ctx.wideProjection as ReadonlyMap<string, string>
      );
    });

    const result = await DbService.repository.wideTable.upsertMany(
      ctx.endpoint.entity.id,
      rows
    );

    // #316: surface the fail-closed geometry outcome so it's never silent.
    if (result.repaired > 0 || result.rejected.length > 0) {
      ctx.counts.geometryRepaired += result.repaired;
      ctx.counts.geometryRejected += result.rejected.length;
      for (const r of result.rejected) {
        if (
          ctx.counts.geometryRejectedSample.length <
          GEOMETRY_REJECTED_SAMPLE_CAP
        ) {
          ctx.counts.geometryRejectedSample.push(r.sourceId);
        }
      }
      logger.warn(
        {
          event: "rest-api.sync.geometry-audit",
          connectorEntityId: ctx.endpoint.entity.id,
          batchSize: mirror.length,
          repaired: result.repaired,
          rejected: result.rejected,
        },
        "Geometry audit repaired or rejected values on import"
      );
    }
  } catch (err) {
    logger.error(
      {
        event: "rest-api.sync.wide-table-mirror-failed",
        connectorEntityId: ctx.endpoint.entity.id,
        batchSize: mirror.length,
        sourceIdRange:
          mirror.length > 0
            ? `${mirror[0].p.sourceId}..${mirror[mirror.length - 1].p.sourceId}`
            : undefined,
        err,
      },
      "Wide-table mirror failed for batch — entity_records rows are intact; next reconcile will backfill"
    );
  }
}

function readBaseUrl(instance: ConnectorInstance): string {
  const cfg = instance.config as { baseUrl?: unknown } | null;
  const baseUrl = cfg?.baseUrl;
  if (typeof baseUrl !== "string" || baseUrl.length === 0) {
    throw new ApiError(
      400,
      ApiCode.REST_API_INVALID_CONFIG,
      `Instance ${instance.id} config.baseUrl is missing or invalid`,
      { connectorInstanceId: instance.id }
    );
  }
  return baseUrl;
}

function readAuth(instance: ConnectorInstance): ApiAuthConfig {
  const cfg = instance.config as { auth?: ApiAuthConfig } | null;
  // Defensive default — older instances created before phase 1 may have
  // a null config; treat as `none`. Phase-1 instances always carry a
  // populated auth block.
  return cfg?.auth ?? { mode: "none" };
}

export function checksumRecord(record: Record<string, unknown>): string {
  // Stable stringification (sorted keys) → SHA-1-equivalent via simple
  // hash. The existing entity_records.checksum is a string; we mirror
  // the spreadsheet pipeline's "any stable hash" approach.
  const sorted = stableStringify(record);
  let hash = 0x811c9dc5;
  for (let i = 0; i < sorted.length; i++) {
    hash ^= sorted.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys
    .map(
      (k) =>
        `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`
    )
    .join(",")}}`;
}

/**
 * Per-endpoint dry run — exercises auth + reachability + recordsPath
 * shape against a single configured endpoint and returns the first 5
 * records as a preview. Read-only: no `entity_records` writes, no
 * `connector_sync` job, no cache invalidation.
 *
 * Returns the structured `TestConnectionResult` for both success and
 * failure. ApiErrors raised in the pipeline (fetch, auth, parse) are
 * caught and projected into `{ ok: false, code, message, details? }`;
 * any other exception bubbles up to the route's generic handler.
 */
/**
 * The result for an endpoint that isn't on the instance. Also returned by
 * the test-connection route for one the caller can't read (#780), so an
 * unreadable endpoint is indistinguishable from an absent one.
 */
export function endpointNotFoundResult(
  endpointEntityId: string,
  instanceId: string
): TestConnectionResult {
  return {
    ok: false,
    code: ApiCode.REST_API_ENDPOINT_NOT_FOUND,
    message: `Endpoint ${endpointEntityId} not configured on instance ${instanceId}`,
  };
}

async function testConnection(
  instance: ConnectorInstance,
  params: TestConnectionParams
): Promise<TestConnectionResult> {
  const endpointEntityId = params.endpointEntityId;
  if (typeof endpointEntityId !== "string" || endpointEntityId.length === 0) {
    return {
      ok: false,
      code: ApiCode.REST_API_ENDPOINT_NOT_FOUND,
      message: "endpointEntityId is required",
    };
  }

  const endpoint =
    await DbService.repository.apiEndpoints.findByEntityId(endpointEntityId);
  if (!endpoint || endpoint.entity.connectorInstanceId !== instance.id) {
    return endpointNotFoundResult(endpointEntityId, instance.id);
  }

  try {
    const baseUrl = readBaseUrl(instance);
    const auth = readAuth(instance);
    const credentials = loadCredentials(instance);
    const pagination = reconstructPagination(
      endpoint.config.pagination,
      (endpoint.config.paginationConfig as Record<string, unknown> | null) ??
        null
    );

    // testConnection is page-1-only by design. `fetchFirstPage` drives
    // the iterator exactly once so per-strategy response inspection
    // still runs (cursor extraction, Link header parsing, etc.) and
    // any config errors surface — but no follow-up fetch fires.
    const fetched = await fetchFirstPage(
      endpoint,
      baseUrl,
      auth,
      credentials,
      pagination
    );

    return { ok: true, sample: fetched.records.slice(0, 5) };
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        ok: false,
        code: err.code,
        message: err.message,
        details: err.details,
      };
    }
    throw err;
  }
}

/**
 * REST API connectors have no account identity for the non-OAuth auth
 * modes (none / apiKey / bearer / basic) — surface the configured
 * baseUrl as the card-chip label so the user can tell instances apart.
 * Falls back to a generic label when the config is malformed.
 */
function toPublicAccountInfo(
  _credentials: Record<string, unknown> | null,
  instance?: ConnectorInstance
) {
  const cfg = instance?.config as { baseUrl?: unknown } | null | undefined;
  const baseUrl =
    typeof cfg?.baseUrl === "string" && cfg.baseUrl.length > 0
      ? cfg.baseUrl
      : "API";
  return { identity: baseUrl, metadata: {} };
}

// ── Probe pipeline (slice 5) ─────────────────────────────────────────
//
// `RestApiAdapter` carries two process-singletons injected at register
// time via `configureRestApiAdapterDeps`: a `ProbeCache` (per-process,
// 60s TTL) holding the merged heuristic + AI-assist result, and an
// optional `ColumnDefinitionClassifier` (Haiku 4.5 by default).
//
// Both are mutable so tests can swap them per-suite.

let probeCache: ProbeCache<DiscoverColumnsResult> | null = null;
let columnClassifier: ColumnDefinitionClassifier | null = null;

export interface RestApiAdapterDeps {
  cache?: ProbeCache<DiscoverColumnsResult>;
  /** Pass `null` explicitly to disable AI-assist; omit to leave unchanged. */
  classifier?: ColumnDefinitionClassifier | null;
}

export function configureRestApiAdapterDeps(deps: RestApiAdapterDeps): void {
  if (deps.cache !== undefined) probeCache = deps.cache;
  if ("classifier" in deps) columnClassifier = deps.classifier ?? null;
}

/** Test-only — wipes both deps so suites start from a clean slate. */
export function __resetRestApiAdapterDepsForTests(): void {
  probeCache = null;
  columnClassifier = null;
}

/**
 * #834: the column definitions the caller can read, the only ones the
 * classifier may suggest (a suggestion becomes a mapping's reference).
 * `null` is no catalog, for a caller that drops the suggestions.
 */
async function loadColumnDefinitionCatalog(
  organizationId: string,
  permissions: PermissionSet | null
): Promise<ColumnDefinitionCatalogEntry[]> {
  if (!permissions) return [];
  const rows =
    await DbService.repository.columnDefinitions.findByOrganizationId(
      organizationId
    );
  const readable = rows.filter((row) =>
    permissions.can("resource.read", {
      type: "column_definition",
      id: row.id,
      createdBy: row.createdBy,
    })
  );
  const orgUnits = await loadColumnOrgUnits(readable);
  return readable.map((row) => ({
    id: row.id,
    label: row.label,
    normalizedKey: row.key,
    description: row.description ?? undefined,
    type: row.type,
    ...(row.type === "number"
      ? {
          unit: resolveColumnUnit(row, orgUnits)?.label ?? null,
          scale: row.scale,
        }
      : {}),
  }));
}

/**
 * The probe pipeline's rich entry point. Used by the discoverColumns
 * route (slice 6) so the response carries samples + source +
 * recordsScanned + degradation alongside the per-column suggestions.
 *
 * Flow:
 *   1. resolve endpoint by entity key (404 if missing)
 *   2. cache hit → return early with `source: "cache"`
 *   3. cache miss → drive `fetchFirstPage`, slice to MAX_RECORDS_SCANNED
 *   4. heuristic layer (`inferColumns`) always runs
 *   5. AI-assist layer (optional): build candidates + load catalog +
 *      call classifier; silent degradation on any throw
 *   6. merge classifications by `sourceField` into the heuristic
 *      columns; cache the merged result; return.
 */
/**
 * Inputs to the probe pipeline. Built by `buildProbeContextFromInstance`
 * for the post-commit detail-view route and (in slice 6) synthesized
 * from the request body for the pre-commit workflow route. Once the
 * context is built, `runProbePipeline` is the single inner pipeline.
 */
interface ProbeContext {
  organizationId: string;
  /** #834: the caller's permissions, which scope the suggestion catalog. */
  permissions: PermissionSet | null;
  endpointKey: string;
  /** Persisted instance id when known (post-commit path); used for logging only. */
  connectorInstanceId?: string;
  baseUrl: string;
  auth: ApiAuthConfig;
  credentials: ApiCredentials | null;
  endpoint: ApiEndpoint;
  pagination: PaginationConfig;
}

async function buildProbeContextFromInstance(
  instance: ConnectorInstance,
  endpointKey: string,
  permissions: PermissionSet | null
): Promise<ProbeContext> {
  const endpoints = await DbService.repository.apiEndpoints.findByInstance(
    instance.id
  );
  const endpoint = endpoints.find((e) => e.entity.key === endpointKey);
  if (!endpoint) {
    throw new ApiError(
      404,
      ApiCode.REST_API_ENDPOINT_NOT_FOUND,
      `No endpoint configured on instance ${instance.id} for entity key "${endpointKey}"`
    );
  }

  return {
    organizationId: instance.organizationId,
    permissions,
    endpointKey,
    connectorInstanceId: instance.id,
    baseUrl: readBaseUrl(instance),
    auth: readAuth(instance),
    credentials: loadCredentials(instance),
    endpoint,
    pagination: reconstructPagination(
      endpoint.config.pagination,
      (endpoint.config.paginationConfig as Record<string, unknown> | null) ??
        null
    ),
  };
}

async function runProbePipeline(
  ctx: ProbeContext,
  opts: { forceRefresh?: boolean; cacheKey: string }
): Promise<DiscoverColumnsResult> {
  if (!probeCache) {
    throw new ApiError(
      500,
      ApiCode.REST_API_OPERATION_FAILED,
      "RestApiAdapter probe cache not configured — register adapters before invoking discoverColumns"
    );
  }

  // #834: suggestions name column definitions, so a cached result is only
  // reusable by a caller who reads the same catalog; the key carries it.
  const catalog = await loadColumnDefinitionCatalog(
    ctx.organizationId,
    ctx.permissions
  );
  const cacheKey = `${opts.cacheKey}:cd:${createHash("sha256")
    .update(
      catalog
        .map((c) => c.id)
        .sort()
        .join(",")
    )
    .digest("hex")
    .slice(0, 16)}`;

  if (opts.forceRefresh) {
    probeCache.invalidate(cacheKey);
  } else {
    const cached = probeCache.get(cacheKey);
    if (cached) {
      return { ...cached, source: "cache" };
    }
  }

  // Live probe. Transform failures here are advisory (degradation),
  // not fatal — the user is mid-edit and needs to see the error to
  // fix their expression. Sync uses the same fetch path but lets the
  // error propagate normally.
  let fetched: Awaited<ReturnType<typeof fetchFirstPage>>;
  try {
    fetched = await fetchFirstPage(
      ctx.endpoint,
      ctx.baseUrl,
      ctx.auth,
      ctx.credentials,
      ctx.pagination
    );
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.code === ApiCode.REST_API_TRANSFORM_FAILED
    ) {
      const result: DiscoverColumnsResult = {
        columns: [],
        source: "live",
        cachedAt: Date.now(),
        recordsScanned: 0,
        degradation: "transform-failed",
        models: [],
        transformError: {
          kind: (err.details?.kind as "parse" | "runtime") ?? "runtime",
          message: (err.details?.message as string) ?? err.message,
        },
      };
      probeCache.set(cacheKey, result);
      return result;
    }
    throw err;
  }
  // #810: `fetchFirstPage` returns the page NUL-stripped, so samples, column
  // keys, the classifier's input and the cached result match what a sync
  // stores in `entity_records`.
  const scanned = fetched.records.slice(0, MAX_RECORDS_SCANNED);
  const inference = inferColumns(scanned);

  // AI-assist layer.
  let degradation: DiscoverColumnsResult["degradation"] = null;
  let models: DiscoverColumnsResult["models"] = [];
  const suggestionsByField = new Map<
    string,
    {
      columnDefinitionId: string | null;
      suggestedNormalizedKey: string;
      suggestedSemanticType: DiscoveredColumn["type"];
      confidence: number;
      rationale: string;
    }
  >();

  if (inference.columns.length === 0) {
    // No candidates — skip the classifier; degradation stays null.
  } else if (!columnClassifier) {
    degradation = "llm-disabled";
  } else {
    try {
      const candidates: ApiClassifierCandidate[] = inference.columns.map(
        (col) => ({
          sourceField: col.key,
          inferredType: col.type,
          samples: (inference.samples[col.key] ?? []).slice(
            0,
            MAX_SAMPLES_PER_COLUMN
          ),
        })
      );
      const classified = await columnClassifier.classify(candidates, catalog, {
        organizationId: ctx.organizationId,
      });
      const classifications = classified.classifications;
      models = classified.models;
      // #838: a suggested id is pre-filled as the column's mapping, so one
      // the model made up, or one outside the caller's catalog, is dropped
      // rather than carried to a commit that would 404 on it.
      const catalogIds = new Set(catalog.map((c) => c.id));
      for (const c of classifications) {
        suggestionsByField.set(c.sourceField, {
          columnDefinitionId:
            c.columnDefinitionId && catalogIds.has(c.columnDefinitionId)
              ? c.columnDefinitionId
              : null,
          suggestedNormalizedKey: c.suggestedNormalizedKey,
          suggestedSemanticType: c.suggestedSemanticType,
          confidence: c.confidence,
          rationale: c.rationale,
        });
      }
    } catch (err) {
      logger.error(
        {
          event: "rest-api.probe.classifier-failed",
          connectorInstanceId: ctx.connectorInstanceId,
          organizationId: ctx.organizationId,
          endpointKey: ctx.endpointKey,
          cause: (err as Error).message,
        },
        "classifier failed; degrading to heuristic-only"
      );
      degradation = "llm-failed";
    }
  }

  const columns = inference.columns.map((col) => {
    const sugg = suggestionsByField.get(col.key);
    return {
      key: col.key,
      label: col.label,
      type: col.type,
      required: col.required,
      sourceField: col.key,
      samples: inference.samples[col.key] ?? [],
      ...(sugg ? { suggestion: sugg } : {}),
    };
  });

  const result: DiscoverColumnsResult = {
    columns,
    source: "live",
    cachedAt: Date.now(),
    recordsScanned: scanned.length,
    degradation,
    models,
  };

  probeCache.set(cacheKey, result);
  return result;
}

async function discoverColumnsWithSamples(
  instance: ConnectorInstance,
  entityKey: string,
  options: { forceRefresh?: boolean; permissions: PermissionSet | null }
): Promise<DiscoverColumnsResult> {
  const ctx = await buildProbeContextFromInstance(
    instance,
    entityKey,
    options.permissions
  );
  return runProbePipeline(ctx, {
    forceRefresh: options.forceRefresh,
    cacheKey: ctx.endpoint.entity.id,
  });
}

/**
 * Pre-commit probe — slice 6. Synthesizes a ProbeContext from a request
 * body (no DB lookup, no persisted ConnectorInstance / ApiEndpoint) and
 * delegates to the shared `runProbePipeline`. Cache key is the canonical
 * `probeInputHash` so the 60-second probe-cache is shared with the
 * client's cache-staleness check (decision 16). Credentials live for
 * the request duration only — they are never persisted (decision 5).
 */
async function probeEndpointDraft(
  organizationId: string,
  body: ProbeEndpointDraftRequestBody,
  permissions: PermissionSet
): Promise<DiscoverColumnsResult> {
  const cacheKey = await probeInputHash({
    organizationId,
    baseUrl: body.baseUrl,
    auth: body.auth,
    credentials: body.credentials,
    endpoint: body.endpoint,
  });
  const ctx: ProbeContext = {
    organizationId,
    permissions,
    endpointKey: "<draft>",
    baseUrl: body.baseUrl,
    auth: body.auth,
    credentials: body.credentials,
    endpoint: synthesizeDraftApiEndpoint(body.endpoint, organizationId),
    pagination: body.endpoint.pagination,
  };
  return runProbePipeline(ctx, {
    forceRefresh: body.forceRefresh,
    cacheKey,
  });
}

/**
 * Preview the raw first-page response for a draft endpoint. Used by
 * the Add-endpoint form's Preview pane so the user can inspect the
 * upstream's JSON shape before committing + drive client-side
 * records-path / JSONata-transform feedback. Skips inference and
 * classification — strict subset of the probe pipeline.
 *
 * Body is capped at PREVIEW_BODY_BYTE_LIMIT (256 KB JSON-serialized);
 * larger responses are truncated and `truncated: true` is set so the
 * UI can surface the cap.
 */
const PREVIEW_BODY_BYTE_LIMIT = 256 * 1024;

async function previewEndpointPage(
  organizationId: string,
  body: PreviewEndpointPageRequestBody
): Promise<PreviewEndpointPageResponse> {
  // Preview deliberately skips both transform application and
  // recordsPath walking — the user's still configuring those, the
  // response shape may not satisfy either yet, and the client-side
  // PreviewPaneUI applies them locally for feedback. We just want
  // the raw upstream body so the user can see what they're working
  // with.
  const fetched = await fetchFirstPage(
    synthesizeDraftApiEndpoint(body.endpoint, organizationId),
    body.baseUrl,
    body.auth,
    body.credentials,
    body.endpoint.pagination,
    { skipRecordsExtraction: true }
  );

  // Cap the rendered body so a 10 MB upstream response doesn't crash
  // the browser. STRUCTURAL truncation: when the serialized body
  // exceeds the cap, walk the tree and slice arrays — never cut the
  // serialized string mid-token. The earlier "serialize → slice →
  // re-parse" approach almost always failed the re-parse step
  // (truncated JSON is invalid), and the fallback returned the raw
  // string prefix, which the UI then JSON.stringified into an
  // escape-laden mess. Structural truncation keeps the wire payload
  // a valid object/array so the PreviewPane renders it like any
  // other JSON.
  let bodyForWire: unknown = fetched.body;
  let truncated = false;
  if (safeStringify(fetched.body).length > PREVIEW_BODY_BYTE_LIMIT) {
    truncated = true;
    bodyForWire = structurallyTruncate(fetched.body);
  }

  return {
    body: bodyForWire,
    status: fetched.status,
    headers: fetched.headers,
    truncated,
  };
}

/**
 * Walk a JSON-shaped value and slice every array to at most
 * `PREVIEW_ARRAY_KEEP` items, recursing into elements that survive.
 * Appends a literal `"__truncated__"` sentinel when a slice happened
 * so the UI can spot it. Objects pass through with their values
 * recursed; primitives pass through unchanged.
 *
 * Conceptually similar to `truncateForPrompt` (used by the JSONata
 * suggester), but with a higher per-array cap because the goal is
 * "show the user enough rows to understand the response shape," not
 * "keep prompt tokens bounded." 10 is enough to show repeat patterns
 * without exploding wire size on responses with embedded large
 * objects (e.g. ArcGIS polygon rings with millions of coordinates).
 */
const PREVIEW_ARRAY_KEEP = 10;
const PREVIEW_TRUNCATED_SENTINEL = "__truncated__";

function structurallyTruncate(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    const kept = value.slice(0, PREVIEW_ARRAY_KEEP).map(structurallyTruncate);
    if (value.length > PREVIEW_ARRAY_KEEP)
      kept.push(PREVIEW_TRUNCATED_SENTINEL);
    return kept;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      out[key] = structurallyTruncate((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Build a minimal `ApiEndpoint` shape from a workflow-draft config.
 * `fetchOnePage` only reads `endpoint.config.*` fields at runtime, so
 * the synthesized `entity` is a structural stub — never persisted,
 * never used beyond signature compatibility with the post-commit path.
 */
function synthesizeDraftApiEndpoint(
  config: ApiEndpointConfig,
  organizationId: string
): ApiEndpoint {
  return {
    entity: {
      id: "<draft-probe>",
      organizationId,
      connectorInstanceId: "<draft-probe>",
      key: "<draft>",
      label: "<draft>",
    } as unknown as ApiEndpoint["entity"],
    config: config as unknown as ApiEndpoint["config"],
  };
}

async function discoverColumns(
  instance: ConnectorInstance,
  entityKey: string
): Promise<DiscoveredColumn[]> {
  // Suggestions are dropped below, so no catalog is needed.
  const result = await discoverColumnsWithSamples(instance, entityKey, {
    permissions: null,
  });
  return result.columns.map((c) => ({
    key: c.key,
    label: c.label,
    type: c.type,
    required: c.required,
  }));
}

// Exposed for slice 6 — pre-commit probe-draft route synthesizes its
// own ProbeContext from the request body and feeds it to runProbePipeline.
export type { ProbeContext };
export {
  buildProbeContextFromInstance,
  runProbePipeline,
  probeEndpointDraft,
  previewEndpointPage,
};

export const restApiAdapter: ConnectorAdapter & {
  discoverColumnsWithSamples: typeof discoverColumnsWithSamples;
  probeEndpointDraft: typeof probeEndpointDraft;
  previewEndpointPage: typeof previewEndpointPage;
} = {
  queryRows: (
    instance: ConnectorInstance,
    query: EntityDataQuery
  ): Promise<EntityDataResult> => importModeQueryRows(instance, query),
  discoverEntities,
  discoverColumns,
  discoverColumnsWithSamples,
  probeEndpointDraft,
  previewEndpointPage,
  toPublicAccountInfo,
  assertSyncEligibility,
  syncInstance,
  testConnection,
};
