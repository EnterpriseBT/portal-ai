/**
 * Orchestrates the Microsoft 365 Excel OAuth callback into a
 * `ConnectorInstance`. Phase A scope:
 *
 *   - Verifies the signed `state` token.
 *   - Exchanges the auth code for refresh + access + id tokens.
 *   - Decodes the id_token's `tid` claim to scope the instance to a
 *     specific Microsoft tenant. Personal MSAs use the well-known
 *     personal tenant id `9188040d-6c67-4c5b-b112-36a304b66dad`.
 *   - Fetches Graph /me for UPN, email, displayName.
 *   - Find-or-update the per-(org, tenantId, microsoftAccountUpn)
 *     ConnectorInstance. The tenantId discriminator is what keeps a
 *     personal MSA and a work account that happen to share an email
 *     alias as **separate** instances.
 *
 * Phases B/D add `searchWorkbooks`, `selectWorkbook`, `sheetSlice`,
 * `resolveWorkbook`, and `fetchWorkbookForSync`.
 */

import type { ConnectorSlug } from "../config/connector-types.config.js";
import { ConnectorTypePolicy } from "./connector-type-policy.service.js";
import {
  clipToLength,
  NAME_MAX_LENGTH,
  type PublicAccountInfo,
} from "@portalai/core/contracts";
import type { Workbook } from "@portalai/spreadsheet-parsing";

import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";
import { ConnectorInstanceAccessService } from "./connector-instance-access.service.js";
import { DbService } from "./db.service.js";
import { JobLockService } from "./job-lock.service.js";
import { MicrosoftAccessTokenCacheService } from "./microsoft-access-token-cache.service.js";
import {
  MicrosoftAuthError,
  MicrosoftAuthService,
  type MicrosoftUserProfile,
  type TokenBundle,
} from "./microsoft-auth.service.js";
import {
  MicrosoftGraphError,
  MicrosoftGraphService,
  type MicrosoftGraphWorkbookListItem,
} from "./microsoft-graph.service.js";
import { WorkbookCacheService } from "./workbook-cache.service.js";
import { xlsxToCache } from "./workbook-adapters/xlsx.adapter.js";
import { environment } from "../environment.js";
import { workbookCacheKey } from "../utils/connector-cache-keys.util.js";
import { decryptCredentials } from "../utils/crypto.util.js";
import { OAuthStateError, verifyState } from "../utils/oauth-state.util.js";
import { SystemUtilities } from "../utils/system.util.js";
import { createLogger } from "../utils/logger.util.js";
import {
  findSheetMetaById,
  inflateSheetPreviewFromChunks,
  sheetId as makeSheetId,
  sliceSheetRectangleFromChunks,
  type PreviewSheet,
  type SliceQuery,
  type SliceResult,
} from "../utils/workbook-preview.util.js";
import { makeLazyWorkbookFromCache } from "../utils/lazy-workbook.util.js";

const logger = createLogger({ module: "microsoft-excel-connector" });

const MICROSOFT_EXCEL_SLUG: ConnectorSlug = "microsoft-excel";

export interface HandleCallbackInput {
  code: string;
  state: string;
}

export interface HandleCallbackResult {
  connectorInstanceId: string;
  accountInfo: PublicAccountInfo;
}

export interface SearchWorkbooksInput {
  connectorInstanceId: string;
  search?: string;
}

export interface SearchWorkbooksResult {
  items: MicrosoftGraphWorkbookListItem[];
}

export interface SelectWorkbookInput {
  connectorInstanceId: string;
  driveItemId: string;
  organizationId: string;
  userId: string;
}

export interface SelectWorkbookResult {
  title: string;
  sheets: PreviewSheet[];
  sliced?: true;
}

function buildAccountInfo(profile: MicrosoftUserProfile): PublicAccountInfo {
  // PublicAccountInfo.metadata only accepts primitive values (string |
  // number | boolean). Personal MSAs have `email: null` — drop the key
  // entirely in that case rather than emit a null value.
  const metadata: Record<string, string | number | boolean> = {
    displayName: profile.displayName,
    tenantId: profile.tenantId,
  };
  if (profile.email) metadata.email = profile.email;
  return { identity: profile.upn, metadata };
}

export class MicrosoftExcelConnectorService {
  static async handleCallback(
    input: HandleCallbackInput
  ): Promise<HandleCallbackResult> {
    const {
      userId,
      organizationId,
      connectorInstanceId: reconnectTargetId,
    } = verifyStateOrApiError(input.state);

    // #710: a new connection needs the owned create. Check before the code
    // exchange, so a caller refused since authorize is never issued tokens.
    if (!reconnectTargetId) {
      await ConnectorInstanceAccessService.assertCanCreateFromState(
        userId,
        organizationId
      );
    }

    // #1276: refused before the code exchange, so no tokens are issued for
    // a type the install doesn't offer. answerOAuthCallback renders it.
    await ConnectorTypePolicy.assertSlugActive(MICROSOFT_EXCEL_SLUG);

    const tokens = await callExchangeOrApiError(input.code);
    const tenantId = decodeTenantIdFromIdToken(tokens.idToken);
    const profile = await callFetchProfileOrApiError(
      tokens.accessToken,
      tenantId
    );

    const definition =
      await DbService.repository.connectorDefinitions.findBySlug(
        MICROSOFT_EXCEL_SLUG
      );
    if (!definition) {
      throw new ApiError(
        500,
        ApiCode.MICROSOFT_OAUTH_DEFINITION_NOT_FOUND,
        "microsoft-excel connector definition is not seeded"
      );
    }

    const credentials = {
      refresh_token: tokens.refreshToken,
      scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : [],
      microsoftAccountUpn: profile.upn,
      microsoftAccountEmail: profile.email,
      microsoftAccountDisplayName: profile.displayName,
      tenantId: profile.tenantId,
      lastRefreshedAt: Date.now(),
    };

    // Reconnect vs. new-connect: only the signed-state reconnect-target
    // path looks up an existing row. The "add connector" flow no longer
    // collapses onto a same-tenant/upn row, so users can hold multiple
    // Microsoft Excel connectors against the same account (typically
    // each pointed at a different workbook via select-workbook later).
    let connectorInstanceId: string;
    if (reconnectTargetId) {
      const target =
        await DbService.repository.connectorInstances.findById(
          reconnectTargetId
        );
      if (
        !target ||
        target.organizationId !== organizationId ||
        target.connectorDefinitionId !== definition.id
      ) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
          "Reconnect target not found for this organization"
        );
      }
      // Phase E reconnect path — reset status + clear lastErrorMessage
      // so an instance previously flipped to `error` by the access-token
      // cache returns to `active` once Microsoft has issued fresh
      // credentials.
      const updated = await DbService.repository.connectorInstances.update(
        target.id,
        {
          credentials: credentials as unknown as string,
          status: "active",
          lastErrorMessage: null,
          updatedBy: userId,
        }
      );
      connectorInstanceId = updated?.id ?? target.id;
    } else {
      // #710: re-checked at the write too (the check above ran before the
      // provider round-trip).
      await ConnectorInstanceAccessService.assertCanCreateFromState(
        userId,
        organizationId
      );
      const created = await DbService.repository.connectorInstances.create({
        id: SystemUtilities.id.v4.generate(),
        organizationId,
        connectorDefinitionId: definition.id,
        name: clipToLength(
          `Microsoft 365 Excel (${profile.upn})`,
          NAME_MAX_LENGTH
        ),
        status: "pending",
        config: null,
        credentials: credentials as unknown as string,
        lastSyncAt: null,
        lastErrorMessage: null,
        enabledCapabilityFlags: { ...definition.capabilityFlags },
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });
      connectorInstanceId = created.id;
    }

    logger.info(
      {
        connectorInstanceId,
        organizationId,
        tenantId: profile.tenantId,
        upn: profile.upn,
      },
      "microsoft-excel OAuth callback completed"
    );

    return {
      connectorInstanceId,
      accountInfo: buildAccountInfo(profile),
    };
  }

  /**
   * List the user's `.xlsx` workbooks. Empty `search` returns the
   * recently-modified set; non-empty hits Graph search with `q=`. The
   * graph service post-filters to `.xlsx` mime + extension; this
   * method only marshals the auth + result shape.
   */
  static async searchWorkbooks(
    input: SearchWorkbooksInput
  ): Promise<SearchWorkbooksResult> {
    const accessToken = await MicrosoftAccessTokenCacheService.getOrRefresh(
      input.connectorInstanceId
    );
    const items = await MicrosoftGraphService.searchWorkbooks(
      accessToken,
      input.search ?? ""
    );
    return { items };
  }

  /**
   * Pre-flight (size + extension), download, parse, cache, and update
   * `instance.config`. Returns the same inline-or-sliced preview shape
   * the file-upload `parseSession` returns so the RegionEditor (Phase
   * C) treats both pipelines the same.
   *
   * The size check uses Graph's lightweight metadata endpoint BEFORE
   * the content download — an oversized workbook is refused with a
   * clean `MICROSOFT_EXCEL_FILE_TOO_LARGE` (status 413) without ever
   * draining bytes through the API process. The extension check is
   * also pre-download.
   */
  static async selectWorkbook(
    input: SelectWorkbookInput
  ): Promise<SelectWorkbookResult> {
    // #769: fail fast before the fetch; the config write re-checks
    // atomically.
    await JobLockService.assertNoneRunning(
      { kind: "connectorInstance", id: input.connectorInstanceId },
      { organizationId: input.organizationId }
    );

    const accessToken = await MicrosoftAccessTokenCacheService.getOrRefresh(
      input.connectorInstanceId
    );

    const head = await MicrosoftGraphService.headWorkbook(
      accessToken,
      input.driveItemId
    );

    const cap = environment.UPLOAD_MAX_FILE_SIZE_BYTES;
    if (head.size > cap) {
      throw new ApiError(
        413,
        ApiCode.MICROSOFT_EXCEL_FILE_TOO_LARGE,
        `Workbook exceeds the configured byte cap (${head.size} > ${cap})`,
        { sizeBytes: head.size, capBytes: cap }
      );
    }

    if (!head.name.toLowerCase().endsWith(".xlsx")) {
      throw new ApiError(
        415,
        ApiCode.MICROSOFT_EXCEL_UNSUPPORTED_FORMAT,
        `Only .xlsx workbooks are supported (got "${head.name}")`
      );
    }

    let download;
    try {
      download = await MicrosoftGraphService.downloadWorkbook(
        accessToken,
        input.driveItemId
      );
    } catch (err) {
      throw mapGraphError(err);
    }

    const nodeStream = MicrosoftGraphService.toNodeReadable(download.stream);

    // Parse the xlsx into the chunked cache. No more buffer-the-world
    // `xlsxToWorkbook`: the adapter spools the download to a temp file and
    // parses it in bounded memory (#997), and the slice/preview/resolve
    // paths all read from the same chunk layout the file-upload pipeline uses.
    const prefix = workbookCacheKey(
      MICROSOFT_EXCEL_SLUG,
      input.connectorInstanceId
    );
    await WorkbookCacheService.deleteSession(prefix);
    const writer = await WorkbookCacheService.beginSession(prefix);
    let nextSheetIdx = 0;
    try {
      await xlsxToCache(nodeStream, writer, {
        resolveSheet: (rawName) => {
          const sheetId = makeSheetId(nextSheetIdx, rawName);
          nextSheetIdx++;
          return { name: rawName, sheetId };
        },
      });
      await writer.finalize("ready");
    } catch (err) {
      await writer.fail(
        err instanceof Error ? err.message : "xlsx parse failed"
      );
      void WorkbookCacheService.deleteSession(prefix).catch(() => {});
      throw err;
    }

    // #769: a sync reads this config, so the write is refused while a job
    // holds the connector.
    await JobLockService.withUnlocked(
      { kind: "connectorInstance", id: input.connectorInstanceId },
      { organizationId: input.organizationId },
      (tx) =>
        DbService.repository.connectorInstances.update(
          input.connectorInstanceId,
          {
            config: {
              driveItemId: input.driveItemId,
              name: head.name,
              fetchedAt: Date.now(),
            },
            updatedBy: input.userId,
          },
          tx
        )
    );

    const title = stripXlsxExtension(head.name);
    const inlineCellsMax = environment.FILE_UPLOAD_INLINE_CELLS_MAX;
    const meta = await WorkbookCacheService.getSessionMeta(prefix);
    if (!meta) {
      throw new ApiError(
        500,
        ApiCode.MICROSOFT_EXCEL_INVALID_PAYLOAD,
        "Session meta missing after finalize"
      );
    }
    let sliced = false;
    const sheets: PreviewSheet[] = [];
    for (const sheetMeta of meta.sheets) {
      const inflated = await inflateSheetPreviewFromChunks(
        prefix,
        sheetMeta,
        inlineCellsMax
      );
      if (inflated.sliced) sliced = true;
      sheets.push(inflated.sheet);
    }

    return sliced ? { title, sheets, sliced: true } : { title, sheets };
  }

  /**
   * Cell-rectangle endpoint backed by the cached `WorkbookData`. Cache
   * miss is fatal — the editor session is responsible for re-calling
   * `selectWorkbook` to refill the cache after TTL.
   */
  static async sheetSlice(input: {
    connectorInstanceId: string;
    sheetId: string;
    rowStart: number;
    rowEnd: number;
    colStart: number;
    colEnd: number;
  }): Promise<SliceResult> {
    const prefix = workbookCacheKey(
      MICROSOFT_EXCEL_SLUG,
      input.connectorInstanceId
    );
    const meta = await WorkbookCacheService.getSessionMeta(prefix);
    if (!meta || meta.status !== "ready") {
      throw new ApiError(
        404,
        ApiCode.FILE_UPLOAD_SESSION_NOT_FOUND,
        `No cached workbook for instance ${input.connectorInstanceId} — call select-workbook first`
      );
    }
    const sheetMeta = findSheetMetaById(meta, input.sheetId);
    if (!sheetMeta) {
      throw new ApiError(
        404,
        ApiCode.FILE_UPLOAD_SLICE_OUT_OF_BOUNDS,
        `Sheet ${input.sheetId} not present in workbook`
      );
    }
    const query: SliceQuery = {
      rowStart: input.rowStart,
      rowEnd: input.rowEnd,
      colStart: input.colStart,
      colEnd: input.colEnd,
    };
    return sliceSheetRectangleFromChunks(prefix, sheetMeta, query);
  }

  /**
   * Resolve the cached `WorkbookData` for the layout-plan-draft
   * dispatcher. Mirrors `GoogleSheetsConnectorService.resolveWorkbook`
   * — cache miss is fatal, no S3 fallback (sync uses
   * `fetchWorkbookForSync` instead, landed in Phase D).
   */
  static async resolveWorkbook(
    connectorInstanceId: string,
    organizationId: string
  ): Promise<Workbook> {
    const instance =
      await DbService.repository.connectorInstances.findById(
        connectorInstanceId
      );
    if (!instance) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        `Connector instance ${connectorInstanceId} not found`
      );
    }
    // #743: another org's instance is absent, not forbidden: the same
    // 404 as an unknown id, so its existence never leaks.
    if (instance.organizationId !== organizationId) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        `Connector instance ${connectorInstanceId} not found`
      );
    }
    const prefix = workbookCacheKey(MICROSOFT_EXCEL_SLUG, connectorInstanceId);
    const meta = await WorkbookCacheService.getSessionMeta(prefix);
    if (!meta || meta.status !== "ready") {
      throw new ApiError(
        404,
        ApiCode.FILE_UPLOAD_SESSION_NOT_FOUND,
        `No cached workbook for instance ${connectorInstanceId} — call select-workbook first`
      );
    }
    return makeLazyWorkbookFromCache(prefix, meta.sheets);
  }

  /**
   * Rebuild the chunked workbook cache for an existing connector
   * instance from Microsoft Graph directly. Used by the
   * edit-layout-plan endpoint when the cache has lapsed (TTL is 1h;
   * `selectWorkbook` populates it but doesn't refresh). Sync is
   * unaffected because sync calls `fetchWorkbookForSync` and skips
   * the cache; the editor needs the cache because the slice loader
   * on the frontend serves cells from there.
   *
   * Mirrors `GoogleSheetsConnectorService.rehydrateWorkbookCache`.
   */
  static async rehydrateWorkbookCache(
    connectorInstanceId: string,
    organizationId: string
  ): Promise<void> {
    const instance =
      await DbService.repository.connectorInstances.findById(
        connectorInstanceId
      );
    if (!instance || instance.organizationId !== organizationId) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        `Connector instance not found: ${connectorInstanceId}`
      );
    }
    const cfg = instance.config as { driveItemId?: string } | null | undefined;
    const driveItemId = cfg?.driveItemId;
    if (!driveItemId) {
      throw new ApiError(
        400,
        ApiCode.MICROSOFT_EXCEL_INVALID_PAYLOAD,
        `Instance ${connectorInstanceId} has no driveItemId in config — call select-workbook first`
      );
    }
    const accessToken =
      await MicrosoftAccessTokenCacheService.getOrRefresh(connectorInstanceId);
    const head = await MicrosoftGraphService.headWorkbook(
      accessToken,
      driveItemId
    );
    const cap = environment.UPLOAD_MAX_FILE_SIZE_BYTES;
    if (head.size > cap) {
      throw new ApiError(
        413,
        ApiCode.MICROSOFT_EXCEL_FILE_TOO_LARGE,
        `Workbook exceeds the configured byte cap (${head.size} > ${cap})`,
        { sizeBytes: head.size, capBytes: cap }
      );
    }
    let download;
    try {
      download = await MicrosoftGraphService.downloadWorkbook(
        accessToken,
        driveItemId
      );
    } catch (err) {
      throw mapGraphError(err);
    }
    const nodeStream = MicrosoftGraphService.toNodeReadable(download.stream);
    const prefix = workbookCacheKey(MICROSOFT_EXCEL_SLUG, connectorInstanceId);
    await WorkbookCacheService.deleteSession(prefix);
    const writer = await WorkbookCacheService.beginSession(prefix);
    let nextSheetIdx = 0;
    try {
      await xlsxToCache(nodeStream, writer, {
        resolveSheet: (rawName) => {
          const sheetId = makeSheetId(nextSheetIdx, rawName);
          nextSheetIdx++;
          return { name: rawName, sheetId };
        },
      });
      await writer.finalize("ready");
    } catch (err) {
      await writer.fail(
        err instanceof Error ? err.message : "xlsx parse failed"
      );
      void WorkbookCacheService.deleteSession(prefix).catch(() => {});
      throw err;
    }
  }

  /**
   * Re-fetch the workbook from Graph at sync time. Reads `driveItemId`
   * from the instance's persisted `config` (sync runs against whichever
   * workbook the user last picked), pre-flights size + extension, then
   * downloads + parses. **Does NOT write the workbook cache** — sync
   * wants fresh bytes on every run, and the cache is scoped to the
   * interactive editor session.
   *
   * Mirrors `GoogleSheetsConnectorService.fetchWorkbookForSync`.
   */
  static async fetchWorkbookForSync(
    connectorInstanceId: string,
    organizationId: string
  ): Promise<{ workbook: Workbook; nulStrippedValues: number }> {
    const instance =
      await DbService.repository.connectorInstances.findById(
        connectorInstanceId
      );
    if (!instance) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        `Connector instance not found: ${connectorInstanceId}`
      );
    }
    // #743: another org's instance is absent, not forbidden: the same
    // 404 as an unknown id, so its existence never leaks.
    if (instance.organizationId !== organizationId) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        `Connector instance not found: ${connectorInstanceId}`
      );
    }
    const cfg = instance.config as { driveItemId?: string } | null | undefined;
    const driveItemId = cfg?.driveItemId;
    if (!driveItemId) {
      throw new ApiError(
        400,
        ApiCode.MICROSOFT_EXCEL_INVALID_PAYLOAD,
        `Instance ${connectorInstanceId} has no driveItemId in config — call select-workbook first`
      );
    }

    const accessToken =
      await MicrosoftAccessTokenCacheService.getOrRefresh(connectorInstanceId);

    const head = await MicrosoftGraphService.headWorkbook(
      accessToken,
      driveItemId
    );

    const cap = environment.UPLOAD_MAX_FILE_SIZE_BYTES;
    if (head.size > cap) {
      throw new ApiError(
        413,
        ApiCode.MICROSOFT_EXCEL_FILE_TOO_LARGE,
        `Workbook exceeds the configured byte cap (${head.size} > ${cap})`,
        { sizeBytes: head.size, capBytes: cap }
      );
    }
    if (!head.name.toLowerCase().endsWith(".xlsx")) {
      throw new ApiError(
        415,
        ApiCode.MICROSOFT_EXCEL_UNSUPPORTED_FORMAT,
        `Only .xlsx workbooks are supported (got "${head.name}")`
      );
    }

    let download;
    try {
      download = await MicrosoftGraphService.downloadWorkbook(
        accessToken,
        driveItemId
      );
    } catch (err) {
      throw mapGraphError(err);
    }

    const nodeStream = MicrosoftGraphService.toNodeReadable(download.stream);

    // Sync runs on a Bull worker and explicitly does NOT persist the
    // workbook cache (each run wants fresh bytes). Pipe the stream
    // through a throwaway chunked-cache session so the parse stays
    // bounded (no buffer-the-world `xlsxToWorkbook`), then return a
    // lazy `Workbook` backed by that prefix. Commit's region reads
    // resolve row windows through `WorkbookCacheService.readRows`
    // for the lifetime of the call.
    //
    // The throwaway prefix uses a fresh uuid so collisions are
    // impossible; cleanup is left to the cache key TTL
    // (`FILE_UPLOAD_CACHE_TTL_SEC`). An explicit delete would race
    // with the lazy row reads inside commit, and threading a
    // cleanup callback through every caller buys little when sync
    // runs are infrequent and the cache rows are small.
    const throwawayPrefix = `connector:sync:${SystemUtilities.id.v4.generate()}`;
    const writer = await WorkbookCacheService.beginSession(throwawayPrefix);
    let nextSheetIdx = 0;
    try {
      await xlsxToCache(nodeStream, writer, {
        resolveSheet: (rawName) => {
          const sheetId = makeSheetId(nextSheetIdx, rawName);
          nextSheetIdx++;
          return { name: rawName, sheetId };
        },
      });
      await writer.finalize("ready");
    } catch (err) {
      // On parse failure, eagerly tear down the throwaway prefix —
      // there's no consumer that needs those keys, so don't wait
      // out the TTL.
      void WorkbookCacheService.deleteSession(throwawayPrefix).catch(() => {});
      throw err;
    }
    const meta = await WorkbookCacheService.getSessionMeta(throwawayPrefix);
    if (!meta) {
      throw new ApiError(
        500,
        ApiCode.MICROSOFT_EXCEL_INVALID_PAYLOAD,
        "Throwaway sync session meta missing after finalize"
      );
    }
    return {
      workbook: makeLazyWorkbookFromCache(throwawayPrefix, meta.sheets),
      // #805: the session writer stripped U+0000 on the way in.
      nulStrippedValues: meta.nulStrippedValues ?? 0,
    };
  }

  /**
   * Linear scan over the org's microsoft-excel instances; matches by
   * `(tenantId, microsoftAccountUpn)`. O(N) — acceptable for v1 (one
   * human, 1–3 Microsoft accounts). Promote to a dedicated repository
   * method when N becomes meaningful.
   */
  private static async findByTenantAndUpn(
    organizationId: string,
    connectorDefinitionId: string,
    tenantId: string,
    upn: string
  ) {
    const instances =
      await DbService.repository.connectorInstances.findByOrgAndDefinition(
        organizationId,
        connectorDefinitionId
      );
    for (const instance of instances) {
      const credentials = readCredentialsObject(instance.credentials);
      if (!credentials) continue;
      if (
        credentials.microsoftAccountUpn === upn &&
        credentials.tenantId === tenantId
      ) {
        return instance;
      }
    }
    return undefined;
  }
}

function stripXlsxExtension(name: string): string {
  return name.replace(/\.xlsx$/i, "");
}

function mapGraphError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (
    err instanceof MicrosoftGraphError ||
    (err as Error)?.name === "MicrosoftGraphError"
  ) {
    const kind = (err as MicrosoftGraphError).kind;
    const message = (err as Error).message;
    const details = (err as MicrosoftGraphError).details;
    switch (kind) {
      case "file_too_large":
        return new ApiError(
          413,
          ApiCode.MICROSOFT_EXCEL_FILE_TOO_LARGE,
          message,
          details
        );
      case "search_failed":
        return new ApiError(502, ApiCode.MICROSOFT_EXCEL_LIST_FAILED, message);
      case "head_failed":
      case "download_failed":
        return new ApiError(502, ApiCode.MICROSOFT_EXCEL_FETCH_FAILED, message);
      default:
        return new ApiError(502, ApiCode.MICROSOFT_EXCEL_FETCH_FAILED, message);
    }
  }
  return new ApiError(
    500,
    ApiCode.MICROSOFT_EXCEL_FETCH_FAILED,
    err instanceof Error ? err.message : "Unknown error"
  );
}

function readCredentialsObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      return decryptCredentials(value) as unknown as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Decode the `tid` claim from a Microsoft id_token (a standard JWT).
 * We only read the payload; signature verification is the token
 * endpoint's responsibility — by the time we hold this token we've
 * already validated against Microsoft over TLS.
 */
function decodeTenantIdFromIdToken(idToken: string): string {
  if (!idToken) {
    throw new ApiError(
      502,
      ApiCode.MICROSOFT_OAUTH_EXCHANGE_FAILED,
      "Microsoft id_token missing — cannot scope instance to tenant"
    );
  }
  const parts = idToken.split(".");
  if (parts.length < 2 || !parts[1]) {
    throw new ApiError(
      502,
      ApiCode.MICROSOFT_OAUTH_EXCHANGE_FAILED,
      "Microsoft id_token is malformed"
    );
  }
  let claims: Record<string, unknown>;
  try {
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    claims = JSON.parse(payloadJson) as Record<string, unknown>;
  } catch {
    throw new ApiError(
      502,
      ApiCode.MICROSOFT_OAUTH_EXCHANGE_FAILED,
      "Microsoft id_token payload is not valid JSON"
    );
  }
  const tid = claims.tid;
  if (typeof tid !== "string" || tid.length === 0) {
    throw new ApiError(
      502,
      ApiCode.MICROSOFT_OAUTH_EXCHANGE_FAILED,
      "Microsoft id_token is missing the `tid` (tenant id) claim"
    );
  }
  return tid;
}

function verifyStateOrApiError(token: string): {
  userId: string;
  organizationId: string;
  connectorInstanceId?: string;
} {
  try {
    return verifyState(token);
  } catch (err) {
    if (err instanceof OAuthStateError) {
      throw new ApiError(
        400,
        ApiCode.MICROSOFT_OAUTH_INVALID_STATE,
        `OAuth state ${err.kind}`
      );
    }
    throw err;
  }
}

async function callExchangeOrApiError(code: string): Promise<TokenBundle> {
  try {
    return await MicrosoftAuthService.exchangeCode({ code });
  } catch (err) {
    if (
      err instanceof MicrosoftAuthError ||
      (err as Error)?.name === "MicrosoftAuthError"
    ) {
      const kind = (err as MicrosoftAuthError).kind;
      const message = err instanceof Error ? err.message : "exchange failed";
      if (kind === "no_refresh_token") {
        throw new ApiError(
          502,
          ApiCode.MICROSOFT_OAUTH_NO_REFRESH_TOKEN,
          message
        );
      }
      throw new ApiError(502, ApiCode.MICROSOFT_OAUTH_EXCHANGE_FAILED, message);
    }
    throw err;
  }
}

async function callFetchProfileOrApiError(
  accessToken: string,
  tenantId: string
): Promise<MicrosoftUserProfile> {
  try {
    return await MicrosoftAuthService.fetchUserProfile(accessToken, tenantId);
  } catch (err) {
    if (
      err instanceof MicrosoftAuthError ||
      (err as Error)?.name === "MicrosoftAuthError"
    ) {
      throw new ApiError(
        502,
        ApiCode.MICROSOFT_OAUTH_USERINFO_FAILED,
        err instanceof Error ? err.message : "userinfo failed"
      );
    }
    throw err;
  }
}
