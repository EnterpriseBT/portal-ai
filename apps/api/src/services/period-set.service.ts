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

import type {
  PeriodResolution,
  PeriodSetCreateRequest,
  PeriodSetListResponse,
  PeriodSetPeriodsQuery,
  PeriodSetUpdateRequest,
} from "@portalai/core/contracts";
import {
  MAX_PERIOD_SETS,
  RESERVED_PERIOD_SET_KEYS,
  type PeriodSet,
  type MonthsPattern,
  type PeriodSetDefinition,
} from "@portalai/core/models";
import {
  BUILTIN_PERIOD_SETS,
  findOverlap,
  generatePeriods,
  isYearSet,
  periodAt,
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
import { lockPeriodSets } from "../utils/period-set-lock.util.js";
import type { PermissionSet } from "./permission-set.js";
import { PeriodSetReferenceService } from "./period-set-reference.service.js";

const logger = createLogger({ module: "period-set-service" });

/** The most periods `GET /:id/periods` returns. */
export const MAX_PERIODS_PER_READ = 500;

const repos = () => DbService.repository;

const toModel = (row: PeriodSetSelect): PeriodSet => row as PeriodSet;

const followsFiscalYear = (def: PeriodSetDefinition): boolean =>
  def.kind === "pattern" &&
  (def.unit === "months" || def.unit === "weeks") &&
  def.anchor.type === "fiscal_year";

/** Whether a set's fiscal-year labels come from the fiscal year: everything
 *  but a pattern with a start of its own, which labels by itself. */
const labeledByFiscalYear = (def: PeriodSetDefinition): boolean =>
  def.kind === "listed" || def.unit === "cycle" || followsFiscalYear(def);

const contextOf = (row: PeriodSetSelect | null): FiscalYearContext | null =>
  row && row.definition.kind === "pattern" && row.definition.unit !== "cycle"
    ? { definition: row.definition }
    : null;

const setRef = (row: Pick<PeriodSetSelect, "id" | "key" | "name">) => ({
  id: row.id,
  key: row.key,
  name: row.name,
});

const short = (p: GeneratedPeriod | null) =>
  p && { name: p.name, start: p.start, end: p.end };

/** What `lookup` answers: the period, or a miss naming what exists. */
export type PeriodLookupResult =
  | {
      set: string;
      setName: string;
      period: { name: string; start: string; end: string };
    }
  | {
      error: "PERIOD_SET_NOT_FOUND" | "PERIOD_NOT_FOUND";
      known: string[];
      /** The set keys that do hold a period by the asked name. */
      inSets: string[];
    };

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
  ): Promise<{ periods: GeneratedPeriod[]; truncated: boolean }> {
    await PeriodSetService.get(organizationId, id);
    const rows = await repos().periodSetPeriods.findForSet(id, {
      ...query,
      limit: MAX_PERIODS_PER_READ + 1,
    });
    return {
      periods: rows.slice(0, MAX_PERIODS_PER_READ),
      truncated: rows.length > MAX_PERIODS_PER_READ,
    };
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
      await lockPeriodSets(organizationId, tx);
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
      await PeriodSetService.assertNameFree(
        organizationId,
        body.name,
        null,
        tx
      );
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
      await lockPeriodSets(organizationId, tx);
      const before = await PeriodSetService.get(organizationId, id, tx);
      const definition = body.definition ?? before.definition;
      const isFiscalYear = body.isFiscalYear ?? before.isFiscalYear;
      PeriodSetService.assertDefinition(definition, isFiscalYear);
      if (body.name !== undefined) {
        await PeriodSetService.assertNameFree(
          organizationId,
          body.name,
          id,
          tx
        );
      }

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
   * while the registry holds a reference to it, or while sets follow it as
   * the fiscal year; otherwise a deleted fiscal year falls back to the
   * calendar year.
   */
  static async remove(
    organizationId: string,
    id: string,
    permissions: PermissionSet
  ): Promise<PeriodSet> {
    return DbService.transaction(async (tx) => {
      await lockPeriodSets(organizationId, tx);
      const row = await PeriodSetService.get(organizationId, id, tx);
      const details = await PeriodSetReferenceService.referrersOf(
        organizationId,
        id,
        permissions,
        tx
      );
      if (row.isFiscalYear) {
        const followers = await repos().periodSets.findFollowingFiscalYear(
          organizationId,
          tx
        );
        details.referrers.push(
          ...followers.map((f) => ({
            type: "period_set" as const,
            id: f.id,
            name: f.name,
          }))
        );
      }
      if (details.referrers.length > 0 || details.hiddenCount > 0) {
        throw new ApiError(
          409,
          ApiCode.PERIOD_SET_IN_USE,
          row.isFiscalYear
            ? `${row.name} is in use. It's your fiscal year, so sets that follow it count too. Remove what uses it first, or mark another fiscal year.`
            : `${row.name} is in use. Remove what uses it first.`,
          details
        );
      }
      // Nothing live holds the set, so what's left in the registry is from
      // deleted pins and views, and mustn't block the delete.
      await repos().periodSetReferences.removeForSet(id, tx);
      await repos().periodSets.hardDelete(id, tx);
      if (row.isFiscalYear) {
        // The calendar year takes over: relabel what it labels.
        await PeriodSetService.regenerate(organizationId, null, true, tx);
      }
      return row;
    });
  }

  /**
   * The period containing `date` in every set the org can name: the
   * built-in calendar sets first, then its own sets by name. `fiscalYear`
   * marks the set that is the organization's fiscal year (`calendar_year`
   * when none is marked). A gap, or a date outside a set, is `period: null`.
   */
  static async resolveDate(
    organizationId: string,
    date: string
  ): Promise<PeriodResolution[]> {
    const rows = await repos().periodSets.findByOrganizationId(organizationId);
    const at = await repos().periodSetPeriods.findAllAt(organizationId, date);
    const marked = rows.some((r) => r.isFiscalYear);
    const year = Number(date.slice(0, 4));
    const builtins = Object.entries(BUILTIN_PERIOD_SETS).map(
      ([key, b]): PeriodResolution => ({
        set: key,
        setName: b.name,
        fiscalYear: key === "calendar_year" && !marked,
        builtin: true,
        period: short(
          periodAt(
            generatePeriods(b.definition, null, {
              firstFiscalYear: year - 1,
              lastFiscalYear: year + 1,
            }),
            date
          )
        ),
      })
    );
    return [
      ...builtins,
      ...rows.map(
        (r): PeriodResolution => ({
          set: r.key,
          setName: r.name,
          fiscalYear: r.isFiscalYear,
          builtin: false,
          period: short(at.get(r.id) ?? null),
        })
      ),
    ];
  }

  /**
   * A named period of a set (`fiscal_year` names the marked set, or the
   * calendar year). A miss says what exists instead: the org's set keys, or
   * some period names from the fiscal year containing `today`, and the
   * sets that do hold a period by that name (`inSets`), so a guessed set
   * key leads to the right one.
   */
  static async lookup(
    organizationId: string,
    setKey: string,
    periodName: string,
    today: string
  ): Promise<PeriodLookupResult> {
    const key = setKey.trim().toLowerCase();
    const rows = await repos().periodSets.findByOrganizationId(organizationId);
    const stored =
      key === "fiscal_year"
        ? rows.find((r) => r.isFiscalYear)
        : rows.find((r) => r.key === key);
    const builtinKey = !stored && key === "fiscal_year" ? "calendar_year" : key;
    const builtins: Record<
      string,
      { name: string; definition: MonthsPattern }
    > = BUILTIN_PERIOD_SETS;
    const builtin = stored ? undefined : builtins[builtinKey];

    const inSets = async (exceptKey: string | null) => {
      const wanted = periodName.trim().toLowerCase();
      const builtinHits = Object.entries(builtins)
        .filter(([, b]) =>
          generatePeriods(b.definition, null).some(
            (p) => p.name.toLowerCase() === wanted
          )
        )
        .map(([k]) => k);
      const ids = new Set(
        await repos().periodSetPeriods.findSetIdsByName(
          organizationId,
          periodName.trim()
        )
      );
      return [
        ...builtinHits,
        ...rows.filter((r) => ids.has(r.id)).map((r) => r.key),
      ].filter((k) => k !== exceptKey);
    };

    if (!stored && !builtin) {
      return {
        error: "PERIOD_SET_NOT_FOUND",
        known: [
          ...Object.keys(BUILTIN_PERIOD_SETS),
          "fiscal_year",
          ...rows.map((r) => r.key),
        ],
        inSets: await inSets(null),
      };
    }

    if (stored) {
      const current = await repos().periodSetPeriods.findAt(stored.id, today);
      const period = await repos().periodSetPeriods.findByName(
        stored.id,
        periodName.trim(),
        { fiscalYear: current?.fiscalYear ?? null, date: today }
      );
      if (period) {
        return {
          set: stored.key,
          setName: stored.name,
          period: short(period)!,
        };
      }
      const known = current
        ? await repos().periodSetPeriods.findByFiscalYear(
            stored.id,
            current.fiscalYear,
            5
          )
        : await repos().periodSetPeriods.findForSet(stored.id, { limit: 5 });
      return {
        error: "PERIOD_NOT_FOUND",
        known: known.map((p) => p.name),
        inSets: await inSets(stored.key),
      };
    }

    const all = generatePeriods(builtin!.definition, null);
    const wanted = periodName.trim().toLowerCase();
    const period = all.find((p) => p.name.toLowerCase() === wanted);
    if (period) {
      return {
        set: builtinKey,
        setName: builtin!.name,
        period: short(period)!,
      };
    }
    const fy = periodAt(all, today)?.fiscalYear ?? Number(today.slice(0, 4));
    return {
      error: "PERIOD_NOT_FOUND",
      known: all
        .filter((p) => p.fiscalYear === fy)
        .slice(0, 5)
        .map((p) => p.name),
      inSets: await inSets(builtinKey),
    };
  }

  // ── helpers ────────────────────────────────────────────────────

  /**
   * Names tell sets apart wherever a key isn't shown (the fiscal-year
   * select, the agent's answers), so no two live sets, nor a set and a
   * built-in, share one, ignoring case and outer spaces.
   */
  private static async assertNameFree(
    organizationId: string,
    name: string,
    exceptId: string | null,
    tx: DbClient
  ): Promise<void> {
    const wanted = name.trim().toLowerCase();
    const builtin = Object.values(BUILTIN_PERIOD_SETS).some(
      (b) => b.name.toLowerCase() === wanted
    );
    const rows = await repos().periodSets.findByOrganizationId(
      organizationId,
      tx
    );
    const clash = rows.some(
      (r) => r.id !== exceptId && r.name.trim().toLowerCase() === wanted
    );
    if (builtin || clash) {
      throw new ApiError(
        409,
        ApiCode.PERIOD_SET_NAME_TAKEN,
        `A period set named "${name.trim()}" already exists. Choose another name.`
      );
    }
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
   * Regenerates `row`'s periods and, when the fiscal year changed, every set
   * it labels: sets that follow it, cycles and lists. Sets that can no
   * longer follow it fail the write with `409 PERIOD_SET_ANCHOR_MISMATCH`,
   * naming them. `row` is null after the fiscal year's delete.
   */
  private static async regenerate(
    organizationId: string,
    row: PeriodSetSelect | null,
    fiscalYearChanged: boolean,
    tx: DbClient
  ) {
    const fiscalYear = contextOf(
      await repos().periodSets.findFiscalYear(organizationId, tx)
    );
    const dependents = fiscalYearChanged
      ? (
          await repos().periodSets.findByOrganizationId(organizationId, tx)
        ).filter((s) => s.id !== row?.id && labeledByFiscalYear(s.definition))
      : [];
    const targets = row ? [row, ...dependents] : dependents;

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
