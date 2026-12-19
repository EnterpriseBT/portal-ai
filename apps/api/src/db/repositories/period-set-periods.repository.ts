/**
 * Repository for `period_set_periods` (#1350): the dated periods core's
 * `generatePeriods` produced for a stored set. Derived rows, replaced whole
 * on every write to their set and deleted with it (`ON DELETE CASCADE`).
 */

import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  lte,
  max,
  min,
  sql,
} from "drizzle-orm";

import type { GeneratedPeriod } from "@portalai/core/utils";

import { periodSetPeriods } from "../schema/index.js";
import { db } from "../client.js";
import type { DbClient } from "./base.repository.js";

/**
 * Rows per INSERT. 1,000 rows × 7 columns binds 7,000 parameters, well
 * under Postgres's 65,535, and keeps each statement's AST shallow.
 */
export const PERIOD_ROWS_CHUNK_SIZE = 1_000;

export interface PeriodSetSpan {
  periodSetId: string;
  periodCount: number;
  firstStart: string | null;
  lastEnd: string | null;
}

const toPeriod = (
  row: typeof periodSetPeriods.$inferSelect
): GeneratedPeriod => ({
  name: row.name,
  ordinal: row.ordinal,
  fiscalYear: row.fiscalYear,
  start: row.startDate,
  end: row.endDate,
});

export class PeriodSetPeriodsRepository {
  /** Deletes a set's periods and writes `periods` in their place. */
  async replaceForSet(
    organizationId: string,
    periodSetId: string,
    periods: GeneratedPeriod[],
    client: DbClient = db
  ): Promise<number> {
    const c = client as typeof db;
    await c
      .delete(periodSetPeriods)
      .where(eq(periodSetPeriods.periodSetId, periodSetId));
    for (let i = 0; i < periods.length; i += PERIOD_ROWS_CHUNK_SIZE) {
      await c.insert(periodSetPeriods).values(
        periods.slice(i, i + PERIOD_ROWS_CHUNK_SIZE).map((p) => ({
          periodSetId,
          organizationId,
          ordinal: p.ordinal,
          fiscalYear: p.fiscalYear,
          name: p.name,
          startDate: p.start,
          endDate: p.end,
        }))
      );
    }
    return periods.length;
  }

  /** A set's periods in start order, optionally overlapping `[from, to]`. */
  async findForSet(
    periodSetId: string,
    opts: { from?: string; to?: string; limit?: number } = {},
    client: DbClient = db
  ): Promise<GeneratedPeriod[]> {
    const rows = await (client as typeof db)
      .select()
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.periodSetId, periodSetId),
          opts.from ? gte(periodSetPeriods.endDate, opts.from) : undefined,
          opts.to ? lte(periodSetPeriods.startDate, opts.to) : undefined
        )
      )
      .orderBy(asc(periodSetPeriods.startDate))
      .limit(opts.limit ?? 500);
    return rows.map(toPeriod);
  }

  /** The period of a set that contains `date`, or null (a gap, or out of span). */
  async findAt(
    periodSetId: string,
    date: string,
    client: DbClient = db
  ): Promise<GeneratedPeriod | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.periodSetId, periodSetId),
          lte(periodSetPeriods.startDate, date),
          gte(periodSetPeriods.endDate, date)
        )
      )
      .orderBy(asc(periodSetPeriods.startDate))
      .limit(1);
    return row ? toPeriod(row) : null;
  }

  /** Every stored set's period containing `date`, keyed by set id. */
  async findAllAt(
    organizationId: string,
    date: string,
    client: DbClient = db
  ): Promise<Map<string, GeneratedPeriod>> {
    const rows = await (client as typeof db)
      .select()
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.organizationId, organizationId),
          lte(periodSetPeriods.startDate, date),
          gte(periodSetPeriods.endDate, date)
        )
      );
    return new Map(rows.map((r) => [r.periodSetId, toPeriod(r)]));
  }

  /** Up to `limit` of a set's periods in one fiscal year, in start order. */
  async findByFiscalYear(
    periodSetId: string,
    fiscalYear: number,
    limit: number,
    client: DbClient = db
  ): Promise<GeneratedPeriod[]> {
    const rows = await (client as typeof db)
      .select()
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.periodSetId, periodSetId),
          eq(periodSetPeriods.fiscalYear, fiscalYear)
        )
      )
      .orderBy(asc(periodSetPeriods.startDate))
      .limit(limit);
    return rows.map(toPeriod);
  }

  /**
   * A set's period by name, ignoring case. A name without its year repeats
   * every year, so the one in `near.fiscalYear` wins, then the one starting
   * nearest `near.date`.
   */
  async findByName(
    periodSetId: string,
    name: string,
    near: { fiscalYear: number | null; date: string },
    client: DbClient = db
  ): Promise<GeneratedPeriod | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.periodSetId, periodSetId),
          sql`lower(${periodSetPeriods.name}) = lower(${name})`
        )
      )
      .orderBy(
        sql`(${periodSetPeriods.fiscalYear} = ${near.fiscalYear}) DESC NULLS LAST`,
        sql`abs(${periodSetPeriods.startDate} - ${near.date}::date)`,
        asc(periodSetPeriods.startDate)
      )
      .limit(1);
    return row ? toPeriod(row) : null;
  }

  /** The org's sets holding a period by this name, ignoring case. */
  async findSetIdsByName(
    organizationId: string,
    name: string,
    client: DbClient = db
  ): Promise<string[]> {
    const rows = await (client as typeof db)
      .selectDistinct({ periodSetId: periodSetPeriods.periodSetId })
      .from(periodSetPeriods)
      .where(
        and(
          eq(periodSetPeriods.organizationId, organizationId),
          sql`lower(${periodSetPeriods.name}) = lower(${name})`
        )
      );
    return rows.map((r) => r.periodSetId);
  }

  /** Count and date span for each set, for the list response. */
  async spans(
    periodSetIds: string[],
    client: DbClient = db
  ): Promise<Map<string, PeriodSetSpan>> {
    const out = new Map<string, PeriodSetSpan>();
    if (periodSetIds.length === 0) return out;
    const rows = await (client as typeof db)
      .select({
        periodSetId: periodSetPeriods.periodSetId,
        periodCount: count(),
        firstStart: min(periodSetPeriods.startDate),
        lastEnd: max(periodSetPeriods.endDate),
      })
      .from(periodSetPeriods)
      .where(inArray(periodSetPeriods.periodSetId, periodSetIds))
      .groupBy(periodSetPeriods.periodSetId);
    for (const r of rows) {
      out.set(r.periodSetId, {
        periodSetId: r.periodSetId,
        periodCount: Number(r.periodCount),
        firstStart: r.firstStart,
        lastEnd: r.lastEnd,
      });
    }
    return out;
  }
}

export const periodSetPeriodsRepo = new PeriodSetPeriodsRepository();
