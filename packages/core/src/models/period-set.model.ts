import { z } from "zod";

import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * Period sets (#1350): named ways an organization divides time, such as its
 * fiscal year, quarters, a 4-4-5 retail calendar, two-week sprints or a
 * one-off goal window. `generatePeriods` (`utils/period-set.util.ts`)
 * expands a definition into dated periods; the API stores those rows so SQL
 * (#1370) and the agent read what the same function produced.
 *
 * Sync with the Drizzle `period_sets` table is enforced at compile time via
 * `apps/api/src/db/schema/type-checks.ts`.
 */

/** Lowercase, starts with a letter; the name SQL and tools use for a set. */
export const PERIOD_SET_KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

/** Keys of the built-in calendar sets and the fiscal-year alias. */
export const RESERVED_PERIOD_SET_KEYS = [
  "fiscal_year",
  "calendar_year",
  "calendar_quarter",
  "calendar_month",
] as const;

export const MAX_PERIOD_SETS = 50;
export const MAX_LISTED_PERIODS = 500;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date, `YYYY-MM-DD`, with no time or zone. */
export const IsoDateSchema = z
  .string()
  .regex(ISO_DATE, "Use a YYYY-MM-DD date")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return (
      date.getUTCFullYear() === y &&
      date.getUTCMonth() === m - 1 &&
      date.getUTCDate() === d
    );
  }, "Not a real date");

/** The dates a set's periods may fall on: the fiscal years 1950–2149
 *  (`PERIOD_SPAN`), whose first may start in 1949. Bounding them caps what
 *  a cycle can generate and keeps every period labelable. */
export const PERIOD_DATE_MIN = "1949-01-01";
export const PERIOD_DATE_MAX = "2149-12-31";

/** A date within `PERIOD_DATE_MIN`–`PERIOD_DATE_MAX`. */
export const PeriodDateSchema = IsoDateSchema.refine(
  (value) => value >= PERIOD_DATE_MIN && value <= PERIOD_DATE_MAX,
  "Pick a date from 1949 to 2149"
);

/** The placeholders a name template may use (see `renderName`). */
export const NAME_TEMPLATE_PLACEHOLDERS = ["fy", "fy2", "n", "mon"] as const;

const NameTemplateSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .superRefine((template, ctx) => {
    const known: readonly string[] = NAME_TEMPLATE_PLACEHOLDERS;
    const unknown = [...template.matchAll(/\{([^{}]*)\}/g)]
      .map((m) => m[1]!)
      .find((token) => !known.includes(token));
    if (unknown !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown placeholder {${unknown}}: use {fy}, {fy2}, {n} or {mon}`,
      });
    }
  });
const FiscalYearLabelSchema = z.enum(["end", "start"]);

export const MonthsAnchorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fiscal_year") }).strict(),
  z
    .object({
      type: z.literal("fixed"),
      startMonth: z.number().int().min(1).max(12),
      startDay: z.number().int().min(1).max(28),
    })
    .strict(),
]);

export const WeeksAnchorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fiscal_year") }).strict(),
  z
    .object({
      type: z.literal("fixed"),
      /** The fiscal year ends on this weekday (0 = Sunday) … */
      yearEnd: z
        .object({
          weekday: z.number().int().min(0).max(6),
          /** … the last one in `month`, or the one nearest its last day. */
          month: z.number().int().min(1).max(12),
          rule: z.enum(["last", "nearest"]),
        })
        .strict(),
    })
    .strict(),
]);

export const MonthsPatternSchema = z
  .object({
    kind: z.literal("pattern"),
    unit: z.literal("months"),
    anchor: MonthsAnchorSchema,
    monthsPerPeriod: z.union(
      [
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(6),
        z.literal(12),
      ],
      { error: "Months per period must be 1, 2, 3, 4, 6 or 12" }
    ),
    fiscalYearLabel: FiscalYearLabelSchema.default("end"),
    nameTemplate: NameTemplateSchema,
  })
  .strict();

export const WeeksPatternSchema = z
  .object({
    kind: z.literal("pattern"),
    unit: z.literal("weeks"),
    anchor: WeeksAnchorSchema,
    /** Week counts per period, repeated through the year: `[4,4,5]`,
     *  `[1]` for weeks, `[52]` for the year itself. The 53rd week of a long
     *  year joins the year's last period. */
    periodWeeks: z.array(z.number().int().min(1).max(52)).min(1).max(52),
    fiscalYearLabel: FiscalYearLabelSchema.default("end"),
    nameTemplate: NameTemplateSchema,
  })
  .strict()
  .refine((d) => 52 % d.periodWeeks.reduce((sum, w) => sum + w, 0) === 0, {
    message: "The week pattern must divide 52 weeks",
    path: ["periodWeeks"],
  });

export const CyclePatternSchema = z
  .object({
    kind: z.literal("pattern"),
    unit: z.literal("cycle"),
    /** The first day of period 1. */
    startDate: PeriodDateSchema,
    lengthDays: z.number().int().min(7).max(364),
    /** The last period is the one containing this date. */
    endDate: PeriodDateSchema.nullable().default(null),
    nameTemplate: NameTemplateSchema,
  })
  .strict()
  .refine((d) => d.endDate === null || d.endDate >= d.startDate, {
    message: "The end date is before the start date",
    path: ["endDate"],
  });

export const ListedPeriodSchema = z
  .object({
    // A plain bound, not `nameField`: importing the contracts layer here
    // would make a models ↔ contracts import cycle.
    name: z.string().trim().min(1, "Period name is required").max(120),
    start: PeriodDateSchema,
    end: PeriodDateSchema,
  })
  .strict()
  .refine((p) => p.start <= p.end, {
    message: "The period ends before it starts",
    path: ["end"],
  });

export const ListedSetSchema = z
  .object({
    kind: z.literal("listed"),
    periods: z
      .array(ListedPeriodSchema)
      .min(1)
      .max(
        MAX_LISTED_PERIODS,
        `A set can list at most ${MAX_LISTED_PERIODS} periods`
      ),
  })
  .strict()
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.periods.forEach((p, i) => {
      if (seen.has(p.name)) {
        ctx.addIssue({
          code: "custom",
          message: `Two periods are named "${p.name}"`,
          path: ["periods", i, "name"],
        });
      }
      seen.add(p.name);
    });
  });

/** Discriminated on `kind`, then `unit`, so an error names the field that
 *  failed in the definition it describes rather than "Invalid input". */
export const PeriodSetDefinitionSchema = z.discriminatedUnion(
  "kind",
  [
    z.discriminatedUnion(
      "unit",
      [MonthsPatternSchema, WeeksPatternSchema, CyclePatternSchema],
      { error: "Unit must be months, weeks or cycle" }
    ),
    ListedSetSchema,
  ],
  { error: "Kind must be pattern or listed" }
);

export type MonthsPattern = z.infer<typeof MonthsPatternSchema>;
export type WeeksPattern = z.infer<typeof WeeksPatternSchema>;
export type CyclePattern = z.infer<typeof CyclePatternSchema>;
export type ListedPeriod = z.infer<typeof ListedPeriodSchema>;
export type ListedSet = z.infer<typeof ListedSetSchema>;
export type PeriodSetDefinition = z.infer<typeof PeriodSetDefinitionSchema>;
export type PeriodSetDefinitionInput = z.input<
  typeof PeriodSetDefinitionSchema
>;

export const PeriodSetKindSchema = z.enum(["pattern", "listed"]);
export type PeriodSetKind = z.infer<typeof PeriodSetKindSchema>;

export const PeriodSetKeySchema = z
  .string()
  .regex(PERIOD_SET_KEY_PATTERN, "Use lowercase letters, digits and _");

export const PeriodSetSchema = CoreSchema.extend({
  organizationId: z.string(),
  key: PeriodSetKeySchema,
  name: z.string().min(1),
  kind: PeriodSetKindSchema,
  definition: PeriodSetDefinitionSchema,
  isFiscalYear: z.boolean(),
}).refine((s) => s.kind === s.definition.kind, {
  message: "kind must match the definition",
  path: ["kind"],
});
export type PeriodSet = z.infer<typeof PeriodSetSchema>;

export class PeriodSetModel extends CoreModel<PeriodSet> {
  get schema() {
    return PeriodSetSchema;
  }

  parse(): PeriodSet {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<PeriodSet> {
    return this.schema.safeParse(this._model);
  }
}

export class PeriodSetModelFactory extends ModelFactory<
  PeriodSet,
  PeriodSetModel
> {
  create(createdBy: string): PeriodSetModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new PeriodSetModel(baseModel.toJSON());
  }
}
