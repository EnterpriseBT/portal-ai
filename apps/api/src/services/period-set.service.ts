/**
 * Period sets (#1350): an organization's fiscal year and its own periods
 * (quarters, 4-4-5 months, sprints, a goal window).
 *
 * Every write takes the org's period-set advisory lock and runs in one
 * transaction: validate, apply the fiscal-year marker and anchoring rules,
 * write the row, then regenerate its periods (and, when the fiscal year
 * changed, every set that follows it) through core's `generatePeriods`. A
 * set that can't follow the new fiscal year rolls the whole write back.
 */

import crypto from "crypto";

import { sql } from "drizzle-orm";

import type {
  PeriodSetCreateRequest,
  PeriodSetInUseDetails,
  PeriodSetListResponse,
  PeriodSetPeriodsQuery,
  PeriodSetUpdateRequest,
} from "@portalai/core/contracts";
import {
  MAX_PERIOD_SETS,
  RESERVED_PERIOD_SET_KEYS,
  type PeriodSet,
  type PeriodSetDefinition,
} from "@portalai/core/models";
import {
  BUILTIN_PERIOD_SETS,
  findOverlap,
  generatePeriods,
  isYearSet,
  PeriodSetGenerationError,
  type FiscalYearContext,
  type GeneratedPeriod,
} from "@portalai/core/utils";

import { ApiCode } from "../constants/api-codes.constants.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import type { PeriodSetSelect } from "../db/schema/zod.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "period-set-service" });

/** The most periods `GET /:id/periods` returns. */
export const MAX_PERIODS_PER_READ = 500;

/** The per-org advisory lock every period-set write takes. */
export const periodSetsLockKey = (organizationId: string): bigint =>
  crypto
    .createHash("sha256")
    .update(`period_sets:${organizationId}`)
    .digest()
    .readBigInt64BE(0);

const repos = () => DbService.repository;

const toModel = (row: PeriodSetSelect): PeriodSet => row as PeriodSet;

const followsFiscalYear = (def: PeriodSetDefinition): boolean =>
  def.kind === "pattern" &&
  (def.unit === "months" || def.unit === "weeks") &&
  def.anchor.type === "fiscal_year";

const contextOf = (row: PeriodSetSelect | null): FiscalYearContext | null =>
  row && row.definition.kind === "pattern" && row.definition.unit !== "cycle"
    ? { definition: row.definition }
    : null;

const setRef = (row: Pick<PeriodSetSelect, "id" | "key" | "name">) => ({
  id: row.id,
  key: row.key,
  name: row.name,
});

/** Before and after a write, for the audit entry. */
export interface PeriodSetWriteResult {
  periodSet: PeriodSet;
  before: PeriodSet | null;
}

export class PeriodSetService {
  static async list(organizationId: string): Promise<PeriodSetListResponse> {
    const rows = await repos().periodSets.findByOrganizationId(organizationId);
    const spans = await repos().periodSetPeriods.spans(rows.map((r) => r.id));
    const marked = rows.find((r) => r.isFiscalYear);
    return {
      periodSets: rows.map((r) => {
        const span = spans.get(r.id);
        return {
          ...toModel(r),
          periodCount: span?.periodCount ?? 0,
          firstStart: span?.firstStart ?? null,
          lastEnd: span?.lastEnd ?? null,
        };
      }),
      builtins: Object.entries(BUILTIN_PERIOD_SETS).map(([key, b]) => ({
        key,
        name: b.name,
      })),
      fiscalYearKey: marked?.key ?? "calendar_year",
    };
  }

  /** One of the org's sets, else `404 PERIOD_SET_NOT_FOUND`. */
  static async get(
    organizationId: string,
    id: string,
    client?: DbClient
  ): Promise<PeriodSet> {
    const row = await repos().periodSets.findInOrganization(
      organizationId,
      id,
      client
    );
    if (!row) {
      throw new ApiError(
        404,
        ApiCode.PERIOD_SET_NOT_FOUND,
        "Period set not found"
      );
    }
    return toModel(row);
  }

  static async periods(
    organizationId: string,
    id: string,
    query: PeriodSetPeriodsQuery
  ): Promise<GeneratedPeriod[]> {
    await PeriodSetService.get(organizationId, id);
    return repos().periodSetPeriods.findForSet(id, {
      ...query,
      limit: MAX_PERIODS_PER_READ,
    });
  }

  static async create(
    organizationId: string,
    userId: string,
    body: PeriodSetCreateRequest
  ): Promise<PeriodSetWriteResult> {
    if ((RESERVED_PERIOD_SET_KEYS as readonly string[]).includes(body.key)) {
      throw new ApiError(
        400,
        ApiCode.PERIOD_SET_KEY_RESERVED,
        `"${body.key}" is a built-in period set key. Choose another key.`
      );
    }
    PeriodSetService.assertDefinition(body.definition, !!body.isFiscalYear);

    return DbService.transaction(async (tx) => {
      await PeriodSetService.lock(organizationId, tx);
      const count = await repos().periodSets.countByOrganization(
        organizationId,
        tx
      );
      if (count >= MAX_PERIOD_SETS) {
        throw new ApiError(
          400,
          ApiCode.PERIOD_SET_LIMIT_REACHED,
          `An organization can have at most ${MAX_PERIOD_SETS} period sets. Delete one to add another.`
        );
      }
      if (await repos().periodSets.findByKey(organizationId, body.key, tx)) {
        throw new ApiError(
          409,
          ApiCode.PERIOD_SET_KEY_TAKEN,
          `A period set with the key "${body.key}" already exists.`
        );
      }
      if (body.isFiscalYear) {
        await repos().periodSets.clearFiscalYear(organizationId, userId, tx);
      }
      const row = await repos().periodSets.create(
        {
          id: crypto.randomUUID(),
          created: Date.now(),
          createdBy: userId,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
          organizationId,
          key: body.key,
          name: body.name,
          kind: body.definition.kind,
          definition: body.definition,
          isFiscalYear: !!body.isFiscalYear,
        },
        tx
      );
      await PeriodSetService.regenerate(
        organizationId,
        row,
        !!body.isFiscalYear,
        tx
      );
      return { periodSet: toModel(row), before: null };
    });
  }

  static async update(
    organizationId: string,
    userId: string,
    id: string,
    body: PeriodSetUpdateRequest
  ): Promise<PeriodSetWriteResult> {
    return DbService.transaction(async (tx) => {
      await PeriodSetService.lock(organizationId, tx);
      const before = await PeriodSetService.get(organizationId, id, tx);
      const definition = body.definition ?? before.definition;
      const isFiscalYear = body.isFiscalYear ?? before.isFiscalYear;
      PeriodSetService.assertDefinition(definition, isFiscalYear);

      if (isFiscalYear && !before.isFiscalYear) {
        await repos().periodSets.clearFiscalYear(organizationId, userId, tx);
      }
      const row = await repos().periodSets.update(
        id,
        {
          name: body.name ?? before.name,
          kind: definition.kind,
          definition,
          isFiscalYear,
          updated: Date.now(),
          updatedBy: userId,
        },
        tx
      );
      if (!row) {
        throw new ApiError(
          404,
          ApiCode.PERIOD_SET_NOT_FOUND,
          "Period set not found"
        );
      }
      const fiscalYearChanged =
        isFiscalYear !== before.isFiscalYear ||
        (isFiscalYear && body.definition !== undefined);
      await PeriodSetService.regenerate(
        organizationId,
        row,
        fiscalYearChanged,
        tx
      );
      return { periodSet: toModel(row), before };
    });
  }

  /**
   * Deletes a set and its periods. Refused with `409 PERIOD_SET_IN_USE`
   * while sets follow it as the fiscal year; with none following, the
   * organization's fiscal year falls back to the calendar year.
   */
  static async remove(organizationId: string, id: string): Promise<PeriodSet> {
    return DbService.transaction(async (tx) => {
      await PeriodSetService.lock(organizationId, tx);
      const row = await PeriodSetService.get(organizationId, id, tx);
      if (row.isFiscalYear) {
        const followers = await repos().periodSets.findFollowingFiscalYear(
          organizationId,
          tx
        );
        if (followers.length > 0) {
          const details: PeriodSetInUseDetails = {
            referrers: followers.map((f) => ({
              type: "period_set",
              id: f.id,
              name: f.name,
            })),
            hiddenCount: 0,
          };
          throw new ApiError(
            409,
            ApiCode.PERIOD_SET_IN_USE,
            `${row.name} is your fiscal year, and other period sets follow it. Give them their own start first, or mark another fiscal year.`,
            details
          );
        }
      }
      await repos().periodSets.hardDelete(id, tx);
      return row;
    });
  }

  // ── helpers ────────────────────────────────────────────────────

  private static async lock(organizationId: string, tx: DbClient) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${periodSetsLockKey(organizationId)}::bigint)`
    );
  }

  /** Rules a definition must meet on its own, before any write. */
  private static assertDefinition(
    definition: PeriodSetDefinition,
    isFiscalYear: boolean
  ) {
    if (definition.kind === "listed") {
      const pair = findOverlap(definition.periods);
      if (pair) {
        throw new ApiError(
          400,
          ApiCode.PERIOD_SET_PERIODS_OVERLAP,
          `"${pair[0]}" and "${pair[1]}" overlap. Periods in one set can't share days.`,
          { periods: pair }
        );
      }
    }
    if (isFiscalYear && !isYearSet(definition)) {
      throw new ApiError(
        400,
        ApiCode.PERIOD_SET_NOT_A_YEAR,
        "Only a repeating set of whole years with its own start can be your fiscal year."
      );
    }
  }

  /**
   * Regenerates `row`'s periods, and every set that follows the fiscal year
   * when it changed. Sets that can no longer follow it fail the write with
   * `409 PERIOD_SET_ANCHOR_MISMATCH`, naming them.
   */
  private static async regenerate(
    organizationId: string,
    row: PeriodSetSelect,
    fiscalYearChanged: boolean,
    tx: DbClient
  ) {
    const fiscalYear = contextOf(
      await repos().periodSets.findFiscalYear(organizationId, tx)
    );
    const targets = fiscalYearChanged
      ? [
          row,
          ...(
            await repos().periodSets.findFollowingFiscalYear(organizationId, tx)
          ).filter((f) => f.id !== row.id),
        ]
      : [row];

    const mismatched: PeriodSetSelect[] = [];
    let written = 0;
    for (const target of targets) {
      let periods: GeneratedPeriod[];
      try {
        periods = generatePeriods(target.definition, fiscalYear);
      } catch (error) {
        if (
          error instanceof PeriodSetGenerationError &&
          error.code === "ANCHOR_MISMATCH" &&
          followsFiscalYear(target.definition)
        ) {
          mismatched.push(target);
          continue;
        }
        throw error;
      }
      if (mismatched.length === 0) {
        written += await repos().periodSetPeriods.replaceForSet(
          organizationId,
          target.id,
          periods,
          tx
        );
      }
    }
    if (mismatched.length > 0) {
      throw new ApiError(
        409,
        ApiCode.PERIOD_SET_ANCHOR_MISMATCH,
        `${mismatched.map((m) => m.name).join(", ")} ${mismatched.length === 1 ? "follows" : "follow"} the fiscal year and can't follow this one: months follow a fiscal year of months, weeks one of weeks. Give ${mismatched.length === 1 ? "it its" : "them their"} own start first.`,
        { sets: mismatched.map(setRef) }
      );
    }
    logger.info(
      { organizationId, sets: targets.length, periods: written },
      "Regenerated period sets"
    );
  }
}
