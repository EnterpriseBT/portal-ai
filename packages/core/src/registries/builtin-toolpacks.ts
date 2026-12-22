/**
 * Built-in toolpack registry.
 *
 * Source of truth for the built-in tool packs and the tools they
 * contain. Imported by both API and web — the API hydrates its
 * `GET /api/toolpacks` response from this list and the web app uses
 * the same records to render the metadata modal and label the
 * `ToolPackChip`.
 *
 * The actual executable tool implementations remain in
 * `apps/api/src/tools/`; this registry only documents what each pack
 * exposes. Descriptions and parameter schemas here are hand-authored
 * to match the corresponding `Tool` class. If they drift, the modal
 * and `tools.service.ts` disagree — a follow-up may codegen this from
 * the Zod input schemas to eliminate the drift risk.
 */

import { z } from "zod";

import type { BulkDispatchMetadata } from "../models/organization-toolpack.model.js";
import { TAG_TARGET_TYPES } from "../models/tag-target.model.js";
import type {
  ToolCapability,
  ResultKind,
  ComputeShape,
  CostHint,
  ToolAuthorization,
} from "../models/tool-capability.model.js";

export type { BulkDispatchMetadata };

// ── Slugs ─────────────────────────────────────────────────────────────

export const BuiltinToolpackSlugSchema = z.enum([
  "data_query",
  "statistics",
  "regression",
  "financial",
  "web_search",
  "entity_management",
  "rbac_management",
  "view_management",
  "visualize",
  "gis",
  // #1050: platform help, attached explicitly. Every tier is entitled to it
  // (`ALWAYS_ENTITLED_PACKS`) and its tool is free.
  "help",
  // #847: the member roster and invitations, on every plan.
  "member_management",
  // #1071: the tag catalog and tag assignments, on every plan.
  "tag_management",
]);

export type BuiltinToolpackSlug = z.infer<typeof BuiltinToolpackSlugSchema>;

// ── Tool & example shapes ─────────────────────────────────────────────

export interface ToolpackToolExample {
  title?: string;
  description?: string;
  input?: unknown;
  output?: unknown;
}

/**
 * `BulkDispatchMetadata` is defined in `organization-toolpack.model.ts`
 * so the schema + type are the single source of truth for both the
 * built-in registry (this file) and the webhook-toolpack schema
 * endpoint shape. Re-exported above.
 *
 * `costHint` drives the route's cost-acknowledgement gate:
 *  - "free": no gate; agent dispatches freely.
 *  - "metered": agent surfaces cost + ETA to user, no API gate.
 *  - "expensive": route requires `acknowledgeCost: true`; agent
 *    must confirm before dispatching.
 */

export interface ToolpackTool {
  name: string;
  description: string;
  parameterSchema: Record<string, unknown>;
  examples?: ToolpackToolExample[];
  /** Opt-in: declares the tool can be bulk-dispatched per-record by
   *  `transform_entity_records`. Tools without this field are
   *  rejected from the tool-kind dispatch route. */
  bulkDispatch?: BulkDispatchMetadata;
  /** Declared capability metadata — the taxonomy substrate (#121).
   *  The three projections (UI/enablement/enforcement) + runtime
   *  cardinality selection all read from this. Attached from the
   *  `CAPABILITIES` matrix below at registry-build time. */
  capability: ToolCapability;
}

/** A tool literal as authored in a pack below — capability is attached
 *  from the `CAPABILITIES` matrix, not declared inline, so the whole
 *  capability matrix stays auditable in one place. */
export type ToolpackToolSpec = Omit<ToolpackTool, "capability">;

export interface BuiltinToolpack {
  slug: BuiltinToolpackSlug;
  name: string;
  description: string;
  iconSlug: string;
  tools: ToolpackTool[];
}

/** A pack as authored below — its tools carry no inline capability. */
export type BuiltinToolpackSpec = Omit<BuiltinToolpack, "tools"> & {
  tools: ToolpackToolSpec[];
};

// ── Helpers for declaring schemas inline ──────────────────────────────

/** Build a JSON-Schema-shaped object literal for a tool's inputs. */
function objectSchema(
  properties: Record<string, Record<string, unknown>>,
  required?: string[]
): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    type: "object",
    properties,
  };
  if (required && required.length > 0) schema.required = required;
  return schema;
}

const stringField = (description: string) => ({ type: "string", description });
const numberField = (description: string) => ({ type: "number", description });
const integerField = (description: string) => ({
  type: "integer",
  description,
});
const booleanField = (description: string) => ({
  type: "boolean",
  description,
});
const stringArrayField = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});
const numberArrayField = (description: string) => ({
  type: "array",
  items: { type: "number" },
  description,
});
const enumField = (values: string[], description: string) => ({
  type: "string",
  enum: values,
  description,
});

/** The standard pure-compute data source (#114): exactly one of a query
 *  handle or inline rows. Spread into a compute tool's `properties`; the
 *  XOR is enforced by the tool's Zod schema, not the JSON-schema `required`. */
const computeSourceFields = (): Record<string, Record<string, unknown>> => ({
  queryHandle: stringField(
    "A queryHandle from sql_query or display_entity_records; the rows it staged are the dataset to compute over. Provide this OR `rows`, not both."
  ),
  rows: {
    type: "array",
    items: { type: "object" },
    description:
      "Inline rows to compute over (alternative to `queryHandle`), keyed by column name.",
  },
});

// ── Registry ──────────────────────────────────────────────────────────

const DATA_QUERY_PACK: BuiltinToolpackSpec = {
  slug: "data_query",
  name: "Data Query",
  description:
    "Run SQL queries against entity data and resolve identities across an Entity Group.",
  iconSlug: "Storage",
  tools: [
    {
      name: "sql_query",
      description:
        "Run a SQL query and return the results to the user. Small results come back inline; larger ones return `{queryHandle, rowCount, schema, samplePeek}` and the rows stream to the UI without entering your context; the table pages through them and says when it can't reach the last row. A result over 100,000 rows comes back `truncated` with its true `matchedCount`; never compute a figure from the returned rows: count, sum or average in SQL over the whole result. Columns read directly from a number column carry its unit (`schema[].unit`, inline `numberColumns`); computed ones don't, except a function that keeps an argument's unit (ROUND, PMT, MAX; PER_UNIT gives a rate). **Do not add a LIMIT**: pass the user's query through unbounded. `samplePeek` is for your own reasoning, not a sample for the user. Use aggregations (COUNT, AVG, GROUP BY) only when the user asked a summary question. A long or expensive query runs as a background job once the user confirms (`acknowledgeCost`). Besides PostgreSQL's own, the platform's spreadsheet-style functions (PMT, IRR, MARGIN, DATEDIFF, MEDIAN, PERIOD_OF, …) work by name; `function_lookup` gives their arguments.",
      parameterSchema: objectSchema(
        {
          sql: stringField("The SQL query to execute"),
          acknowledgeCost: booleanField(
            "Confirms a background run. A query too slow or expensive to run inline is first rejected with `SQL_QUERY_COST_NOT_ACKNOWLEDGED`: tell the user it'll run in the background and end your turn, then retry with `true` after they reply. Set on a first attempt or in the same turn as the rejection, it is rejected. The result arrives as the same handle envelope."
          ),
        },
        ["sql"]
      ),
      examples: [
        {
          title: "Aggregate orders by status",
          input: {
            sql: "SELECT status, COUNT(*) AS n FROM orders GROUP BY status",
          },
          output: {
            rows: [
              { status: "open", n: 12 },
              { status: "shipped", n: 87 },
            ],
          },
        },
      ],
    },
    {
      name: "display_entity_records",
      description:
        "Render every record of an entity as one live table for the user. Use it whenever the user asks to show, display, list or see an entity, whatever its size: the rows stage through a query handle and the table hydrates itself, so don't paginate or sample. The table pages through the rows and says when it can't reach the last one. Returns `{queryHandle, rowCount, schema, samplePeek}`. A result over 100,000 rows comes back `truncated` with its true `matchedCount`; never compute a figure from the returned rows: count, sum or average in SQL over the whole result. Acknowledge the count in one sentence ('Found 5,402 parcels.', from `matchedCount` when `truncated`), then stop. For filters, joins, aggregations or derived columns, use `sql_query`.",
      parameterSchema: objectSchema(
        {
          entityKey: stringField(
            "The entity's table key as listed in `_meta_entities` (e.g. 'parcels', 'contacts')."
          ),
          columns: stringArrayField(
            "Columns to show, by `wideColumnName` from `station_context`. Omit for every column."
          ),
        },
        ["entityKey"]
      ),
    },
    {
      name: "resolve_identity",
      description:
        "Find the records across an Entity Group's member entities that share a link value, as the user can see them: one match per curated view (`viewKey`, its `sql_query` name), primary entity first. Records use `sql_query`'s column names (each column's `wideColumnName`), capped at 100 per match; `truncated: true` means more exist, so narrow with `sql_query`. Only groups listed in `station_context` resolve.",
      parameterSchema: objectSchema(
        {
          entityGroupName: stringField("Name of the Entity Group"),
          linkValue: stringField(
            "The link value to search for across member entities"
          ),
        },
        ["entityGroupName", "linkValue"]
      ),
    },
  ],
};

const VISUALIZE_PACK: BuiltinToolpackSpec = {
  slug: "visualize",
  name: "Visualize",
  description:
    "Render expressive, interactive D3 visualizations from SQL query results.",
  iconSlug: "AutoGraph",
  tools: [
    {
      name: "visualize_d3",
      description:
        "Render an interactive D3 visualization from a SQL query. Describe the chart you want in `instruction` (type, encodings, emphasis) — the render program is generated for you. Charts use the theme's accessible palette and label their series; you don't choose colours. Do not add a LIMIT; result size is handled automatically (rows stream to the widget via a handle when large). A result over 100,000 rows comes back `truncated` with its true `matchedCount`; never compute a figure from the returned rows: count, sum or average in SQL over the whole result. Each call charges 80 usage units from the organization's expensive allocation — the heaviest single charge in the catalog; prefer one well-specified call over iterating.",
      parameterSchema: objectSchema(
        {
          sql: stringField("The SQL query whose rows feed the visualization"),
          instruction: stringField(
            "A natural-language description of the visualization to render: chart type, which columns (from the `sql` results) map to which encodings, and any emphasis."
          ),
          title: stringField("Optional display title for the widget"),
        },
        ["sql", "instruction"]
      ),
      examples: [
        {
          title: "Revenue by month as a bar chart",
          input: {
            sql: "SELECT month, SUM(revenue) AS revenue FROM sales GROUP BY month ORDER BY month",
            instruction:
              "Vertical bar chart: month on the x-axis, total revenue on the y-axis.",
          },
          output: { type: "d3" },
        },
      ],
    },
  ],
};

const GIS_PACK: BuiltinToolpackSpec = {
  slug: "gis",
  name: "GIS",
  description:
    "Map imported geometry: render interactive maps from SQL. Spatial math (distance, area, containment, buffers) is written directly as PostGIS `ST_*` in a SQL query — this pack ships the one thing SQL can't do, the map itself.",
  iconSlug: "Map",
  tools: [
    {
      name: "visualize_map",
      description:
        "Render an interactive map from a SQL query and a declarative MapSpec. Layers bind to a `geometry` column or a lat/lng pair. Colour features with `colorBy`, which draws a legend: the style fields `color` and `outlineColor` are refused, and `palette` and `stops` colours are ignored. Colours come from the theme: the first eight categories get distinct colours and the rest share one. Other style values take literals or MapLibre expressions. Give the spec a `popup.template` naming the feature's name or id column and its colour column, e.g. `{{name}} · {{zoning}}`, unless the user describes the popup; it serves every layer, so name only columns every layer has. Result size is handled automatically: do not add a LIMIT. A result over 100,000 rows comes back `truncated` with its true `matchedCount`; never compute a figure from the returned rows: count, sum or average in SQL over the whole result.",
      parameterSchema: objectSchema(
        {
          sql: stringField(
            "SQL selecting the rows to map. Select the raw geometry column (aliased `geom`) when the result may be large so it can render as vector tiles."
          ),
          spec: {
            type: "object",
            description:
              "A MapSpec: { basemap?, initialView?, layers: [{ kind: points|polygons|lines|heatmap|cluster, source: {geometryColumn} | {latColumn,lngColumn}, style?, label?, aggregation? }], popup?: { template } }, where the template's `{{column}}` placeholders fill the details shown when a feature is clicked. Style values accept MapLibre expressions (case/match/interpolate/get); `colorBy` is sugar that also drives a legend — set `colorBy.scale` ('categorical' | 'step' | 'interpolate') to pick the colour scale, where 'interpolate' is a smooth continuous gradient for a numeric column (absent ⇒ inferred: numeric → banded step, else categorical); a lines layer ignores `opacity`, so its colour keeps its contrast. Zoomed out, dense layers summarize automatically (polygons/points as grid bins, lines as a raw importance-ranked network); `aggregation.treatment` ('bins' | 'none') overrides that per-kind default. 1–8 layers.",
          },
          title: stringField("Optional display title for the map widget"),
        },
        ["sql", "spec"]
      ),
      examples: [
        {
          title: "Vacant parcels coloured by zoning",
          input: {
            sql: "SELECT c_geom AS geom, c_prop_class FROM er__parcels",
            spec: {
              layers: [
                {
                  kind: "polygons",
                  source: { geometryColumn: "geom" },
                  style: {
                    colorBy: { column: "c_prop_class" },
                  },
                },
              ],
              popup: { template: "{{c_address}} — {{c_prop_class}}" },
            },
          },
          output: { type: "geo" },
        },
      ],
    },
    {
      name: "geocode",
      description:
        "Convert an address or place into WGS84 latitude/longitude; use it before visualize_map when the data has addresses but no coordinates. Never invent coordinates: relay a typed failure.",
      parameterSchema: objectSchema(
        { address: stringField("The address or place to geocode.") },
        ["address"]
      ),
      examples: [
        {
          title: "Geocode an address",
          input: { address: "123 Main St, Salt Lake City, UT" },
          output: { lat: 40.7, lng: -111.9, cached: false },
        },
      ],
    },
    {
      name: "reverse_geocode",
      description:
        "Convert WGS84 latitude/longitude into an address. Never invent an address: relay a typed failure.",
      parameterSchema: objectSchema(
        {
          lat: numberField("Latitude in WGS84."),
          lng: numberField("Longitude in WGS84."),
        },
        ["lat", "lng"]
      ),
      examples: [
        {
          title: "Reverse-geocode a coordinate",
          input: { lat: 40.7, lng: -111.9 },
          output: { address: "123 Main St, Salt Lake City, UT", cached: false },
        },
      ],
    },
    {
      name: "bulk_geocode_records",
      description:
        "Geocode every address in an entity column into GeoJSON Points as a background job; use it for 100 or more rows instead of geocode in a loop. It returns a jobId and a progress widget at once, and the entity is locked from edits until the job completes.\n\n**Cost confirmation.** Each uncached address is charged against the plan's expensive allocation; cached ones are free. The first call is rejected with an estimate: tell the user the cost, and retry with `acknowledgeCost: true` only after they reply. Needs write permission on the entity.",
      parameterSchema: objectSchema(
        {
          connectorEntityId: stringField(
            "The entity whose address column is geocoded."
          ),
          sourceColumnKey: stringField(
            "The address column's `normalizedKey`, from `station_context`."
          ),
          targetColumnKey: stringField(
            'The `normalizedKey` of a column whose `type` is `"geometry"` in `station_context`, to write GeoJSON Points into; never another column. If the entity has none, say so and offer to add one; add it only if the user agrees.'
          ),
          acknowledgeCost: {
            type: "boolean",
            description:
              "Set true ONLY after surfacing the cost to the user and receiving a reply.",
          },
        },
        ["connectorEntityId", "sourceColumnKey", "targetColumnKey"]
      ),
      examples: [
        {
          title: "Geocode a parcels address column (after cost ack)",
          input: {
            connectorEntityId: "ce_parcels",
            sourceColumnKey: "address",
            targetColumnKey: "location",
            acknowledgeCost: true,
          },
          output: { jobId: "job_123", blockKind: "bulk-job-progress" },
        },
      ],
    },
  ],
};

const STATISTICS_PACK: BuiltinToolpackSpec = {
  slug: "statistics",
  name: "Statistics",
  description:
    "K-means clustering and hypothesis testing for numeric columns. Descriptive statistics, correlation, outlier detection, and group-by aggregation are expressed directly in sql_query.",
  iconSlug: "BarChart",
  tools: [
    {
      name: "cluster",
      description:
        "k-means clustering on numeric `columns` over a `queryHandle` from sql_query (or inline `rows`). Small data gets an exact fit with per-row assignments; a large handle uses mini-batch k-means and returns `centroids` and cluster `sizes` without per-row assignments.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          columns: stringArrayField(
            "Numeric columns to cluster on (keys in the rows)"
          ),
          k: integerField("Number of clusters (>= 2)"),
          standardize: booleanField(
            "Z-score each column before clustering. Centroids are returned in original units. Default false."
          ),
          seed: integerField("Seed for reproducible cluster initialization"),
          maxIterations: integerField("Maximum k-means iterations"),
        },
        ["columns", "k"]
      ),
      examples: [
        {
          title: "Segment customers into 3 clusters by spend and frequency",
          input: {
            queryHandle: "qh-9f3c",
            columns: ["spend", "frequency"],
            k: 3,
          },
          output: {
            clusters: [0, 2, 1, 0, 2],
            centroids: [
              [120.5, 2.1],
              [880.0, 9.4],
              [430.2, 5.0],
            ],
          },
        },
      ],
    },
    {
      name: "hypothesis_test",
      description:
        "Run a hypothesis test (one-sample, two-sample or paired t-test, Mann-Whitney U, or chi-squared) and return the statistic and a two-tailed p-value. Column tests read a `queryHandle` from sql_query (or inline `rows`); chi_squared takes `observed` and `expected` directly. Mann-Whitney uses the normal approximation, weak for small samples (n < 10) with heavy ties. The two-sample t-test assumes equal variance (Student's, not Welch's).",
      parameterSchema: objectSchema(
        {
          test: enumField(
            [
              "t_test_one_sample",
              "t_test_two_sample",
              "t_test_paired",
              "mann_whitney",
              "chi_squared",
            ],
            "Which test to run."
          ),
          // Optional data source: column-based tests need rows; chi_squared
          // uses observed/expected directly and needs neither.
          ...computeSourceFields(),
          columnA: stringField(
            "First numeric column (one-sample sample, or sample 1)"
          ),
          columnB: stringField("Second numeric column (sample 2)"),
          mu: numberField(
            "Hypothesized mean for one-sample t-test. Default 0."
          ),
          observed: {
            type: "array",
            items: { type: "number", minimum: 0 },
            description: "Observed counts for chi_squared.",
          },
          expected: {
            type: "array",
            items: { type: "number" },
            description:
              "Expected counts for chi_squared (same length as observed; each > 0).",
          },
          df: integerField(
            "Degrees of freedom for chi_squared. Default observed.length - 1."
          ),
        },
        ["test"]
      ),
    },
  ],
};

const REGRESSION_PACK: BuiltinToolpackSpec = {
  slug: "regression",
  name: "Regression",
  description:
    "Linear, multivariate, polynomial, and logistic regression, and time-series forecasting. Trend lines, decomposition, and changepoint detection are expressed directly in sql_query.",
  iconSlug: "TrendingUp",
  tools: [
    {
      name: "regression",
      description:
        "Linear, multivariate-linear or polynomial regression over a `queryHandle` from sql_query (or inline `rows`). Returns coefficients with a parallel `direction` array (increasing, decreasing or flat), R-squared, residuals, standard errors, t-statistics, p-values and confidence intervals. Report a trend's direction from `direction`, not from a coefficient's sign.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          x: stringField(
            "Independent variable column (a key in the rows). Use this OR `xColumns`."
          ),
          xColumns: stringArrayField(
            "Independent variables for multivariate-linear regression (keys in the rows)"
          ),
          y: stringField("Dependent variable column (a key in the rows)"),
          type: enumField(["linear", "polynomial"], "Regression type"),
          degree: integerField(
            "Polynomial degree (default 2; ignored for linear)"
          ),
          confidence: numberField(
            "Confidence level for the coefficient intervals (default 0.95)"
          ),
        },
        ["y", "type"]
      ),
      examples: [
        {
          title: "Linear fit of price vs. square footage",
          input: {
            queryHandle: "qh-9f3c",
            x: "sqft",
            y: "price",
            type: "linear",
          },
          output: { coefficients: [25000, 188.4], rSquared: 0.74 },
        },
      ],
    },
    {
      name: "logistic_regression",
      description:
        "Binary logistic regression over a `queryHandle` from sql_query (or inline `rows`). Small data gets an exact IRLS fit with coefficients, per-row probabilities, log-loss, accuracy and iterations; a large handle uses online SGD and returns coefficients with prequential log-loss and accuracy, without per-row probabilities.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          x: stringField("Single predictor column. Use this OR `xColumns`."),
          xColumns: stringArrayField("Predictor columns (keys in the rows)"),
          y: stringField("Binary outcome column (0/1, true/false)"),
          maxIterations: integerField("Maximum IRLS iterations (default 100)"),
        },
        ["y"]
      ),
    },
    {
      name: "forecast",
      description:
        "Holt-Winters exponential smoothing forecast over a `queryHandle` from sql_query (or inline `rows`): multi-step point forecasts, prediction intervals and MAPE. It streams in one ordered pass, so any row count works. Smoothing parameters aren't auto-optimized.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          dateColumn: stringField("Date column (a key in the rows)"),
          valueColumn: stringField(
            "Numeric column to forecast (a key in the rows)"
          ),
          horizon: integerField("Number of future periods to forecast"),
          seasonalPeriod: integerField(
            "Seasonal period (omit for non-seasonal)"
          ),
          seasonality: enumField(
            ["none", "additive", "multiplicative"],
            "Seasonal component (default none)"
          ),
          trend: enumField(
            ["none", "additive"],
            "Trend component (default additive)"
          ),
          alpha: numberField("Level smoothing parameter (default 0.5)"),
          beta: numberField("Trend smoothing parameter (default 0.1)"),
          gamma: numberField("Seasonal smoothing parameter (default 0.1)"),
          confidence: numberField(
            "Confidence level for the prediction intervals (default 0.95)"
          ),
        },
        ["dateColumn", "valueColumn", "horizon"]
      ),
    },
  ],
};

const FINANCIAL_PACK: BuiltinToolpackSpec = {
  slug: "financial",
  name: "Financial",
  description:
    "Time-value-of-money, NPV/IRR (regular and irregular dates), depreciation, amortization, technical indicators, and portfolio risk metrics.",
  iconSlug: "Paid",
  tools: [
    {
      name: "tvm",
      description:
        "Time-value-of-money. Solve for present value, future value, payment, rate, or number of periods given the other inputs.",
      parameterSchema: objectSchema(
        {
          op: enumField(
            ["pv", "fv", "pmt", "rate", "nper"],
            "Which variable to solve for"
          ),
          rate: numberField("Periodic interest rate"),
          nper: numberField("Number of periods"),
          pmt: numberField("Per-period payment"),
          pv: numberField("Present value"),
          fv: numberField("Future value"),
          guess: numberField(
            "Initial-guess rate for the solver (default 0.1). Only used for op = rate."
          ),
        },
        ["op"]
      ),
      examples: [
        {
          title: "Compute monthly mortgage payment",
          input: {
            op: "pmt",
            rate: 0.06 / 12,
            nper: 360,
            pv: -200000,
            fv: 0,
          },
          output: { pmt: 1199.1 },
        },
      ],
    },
    {
      name: "npv",
      description:
        "Compute net present value given a discount rate and cash flow series.",
      parameterSchema: objectSchema(
        {
          rate: numberField("Periodic discount rate"),
          cashFlows: numberArrayField(
            "Cash flow series (negative = outflow). First element is t=0."
          ),
        },
        ["rate", "cashFlows"]
      ),
    },
    {
      name: "irr",
      description: "Compute internal rate of return for a cash flow series.",
      parameterSchema: objectSchema(
        {
          cashFlows: numberArrayField(
            "Cash flow series. Must contain at least one positive and one negative value."
          ),
        },
        ["cashFlows"]
      ),
    },
    {
      name: "xnpv",
      description:
        "Net present value over irregular-date cashflows (Excel XNPV semantics).",
      parameterSchema: objectSchema(
        {
          rate: numberField("Annualized discount rate"),
          cashFlows: {
            type: "array",
            description: "Cash flows with explicit dates (at least 2)",
            items: objectSchema(
              {
                date: stringField("ISO date (YYYY-MM-DD)"),
                amount: numberField("Cash flow amount"),
              },
              ["date", "amount"]
            ),
          },
        },
        ["rate", "cashFlows"]
      ),
    },
    {
      name: "xirr",
      description:
        "Internal rate of return over irregular-date cashflows (Excel XIRR semantics).",
      parameterSchema: objectSchema(
        {
          cashFlows: {
            type: "array",
            description: "Cash flows with explicit dates (at least 2)",
            items: objectSchema(
              {
                date: stringField("ISO date (YYYY-MM-DD)"),
                amount: numberField("Cash flow amount"),
              },
              ["date", "amount"]
            ),
          },
          guess: numberField("Initial guess (default 0.1)"),
        },
        ["cashFlows"]
      ),
    },
    {
      name: "depreciation",
      description:
        "Compute a depreciation schedule (or a single period) using straight-line, declining-balance, or double-declining-balance.",
      parameterSchema: objectSchema(
        {
          method: enumField(
            ["straight_line", "declining_balance", "double_declining_balance"],
            "Depreciation method"
          ),
          cost: numberField("Asset cost"),
          salvage: numberField("Salvage value"),
          life: integerField("Useful life in periods"),
          period: integerField("Optional single period to return"),
          factor: numberField(
            "Override factor for declining_balance / double_declining_balance (default 1 and 2)"
          ),
        },
        ["method", "cost", "salvage", "life"]
      ),
    },
    {
      name: "amortize",
      description:
        "Loan amortization schedule: payment, principal, interest and balance per period, with optional extra principal.",
      parameterSchema: objectSchema(
        {
          principal: numberField("Loan principal"),
          annualRate: numberField("Annual interest rate (e.g. 0.06)"),
          periods: integerField("Total number of periods"),
          compounding: enumField(
            ["weekly", "biweekly", "monthly", "quarterly", "annual"],
            "Compounding frequency (default monthly)"
          ),
          extraPayment: numberField("Additional principal payment per period"),
        },
        ["principal", "annualRate", "periods"]
      ),
    },
    {
      name: "var_cvar",
      description:
        "Value-at-Risk and Conditional VaR (Expected Shortfall) over a returns series (a `queryHandle` from sql_query, or inline `rows`). Both are returned as positive loss magnitudes.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          returnColumn: stringField("Returns column (a key in the rows)"),
          confidence: numberField("Confidence level in (0, 1) (default 0.95)"),
          method: enumField(["historical", "parametric"], "Estimation method"),
        },
        ["returnColumn"]
      ),
    },
    {
      name: "portfolio_metrics",
      description:
        "Portfolio performance over a returns series (a `queryHandle` from sql_query, or inline `rows`): total return, CAGR, Sortino, Calmar and max drawdown; with a benchmark, also beta, alpha, information ratio, tracking error and up/down capture.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          returnColumn: stringField("Returns column (a key in the rows)"),
          dateColumn: stringField(
            "Date/period column ordering the returns (total return + max drawdown are order-sensitive). Required to stream past 100k rows."
          ),
          benchmarkQueryHandle: stringField(
            "Optional queryHandle for benchmark returns (enables beta/alpha/etc.)"
          ),
          benchmarkRows: {
            type: "array",
            items: { type: "object" },
            description:
              "Inline benchmark rows (alternative to benchmarkQueryHandle)",
          },
          benchmarkReturnColumn: stringField(
            "Return column within the benchmark rows. Required when a benchmark source is supplied."
          ),
          benchmarkDateColumn: stringField(
            "Date/period column ordering the benchmark series (aligned by position with the portfolio). Required to stream a benchmark past 100k rows."
          ),
          riskFreeRate: numberField(
            "Per-period risk-free rate for Sortino / alpha (default 0)"
          ),
          periodicity: enumField(
            ["daily", "weekly", "monthly", "quarterly", "annual"],
            "Annualization periodicity"
          ),
        },
        ["returnColumn"]
      ),
    },
    {
      name: "bond_math",
      description:
        "Fixed-coupon bullet bond price, yield-to-maturity, Macaulay and modified duration, and convexity. No callable, floating-rate or inflation-linked features, and no day-count conventions.",
      parameterSchema: objectSchema(
        {
          op: enumField(
            ["price", "ytm", "duration", "convexity"],
            "Which quantity to compute"
          ),
          face: numberField("Face value"),
          couponRate: numberField("Annual coupon rate (e.g. 0.05)"),
          maturity: numberField("Years to maturity"),
          frequency: integerField("Coupon payments per year (default 2)"),
          price: numberField("Clean price (required when solving for ytm)"),
          yield: numberField(
            "Yield (required when solving for price/duration/convexity)"
          ),
          guess: numberField(
            "Initial-guess yield for the YTM solver (default 0.05)"
          ),
        },
        ["op", "face", "couponRate", "maturity"]
      ),
    },
    {
      name: "technical_indicator",
      description:
        "Compute a technical indicator on a time series (a `queryHandle` from sql_query, or inline `rows`). A small input returns `{ dates, values }` inline; a large handle is folded in one ordered pass into a new query handle, returned as a `data-table` you can chart or query further.",
      parameterSchema: objectSchema(
        {
          ...computeSourceFields(),
          dateColumn: stringField("Date column (a key in the rows)"),
          valueColumn: stringField("Price/value column (a key in the rows)"),
          indicator: enumField(
            [
              "SMA",
              "EMA",
              "RSI",
              "MACD",
              "BB",
              "ATR",
              "OBV",
              "Stochastic",
              "ADX",
              "VWAP",
              "WilliamsR",
              "CCI",
              "ROC",
              "PSAR",
              "Ichimoku",
              "Donchian",
            ],
            "Indicator type"
          ),
          params: {
            type: "object",
            description:
              "Optional indicator parameters (e.g. period, stdDev, signalPeriod, conversionPeriod, basePeriod, spanPeriod, displacement, step, max).",
          },
        },
        ["dateColumn", "valueColumn", "indicator"]
      ),
    },
  ],
};

const WEB_SEARCH_PACK: BuiltinToolpackSpec = {
  slug: "web_search",
  name: "Web Search",
  description:
    "Search the public web for current information beyond the model's training cutoff.",
  iconSlug: "TravelExplore",
  tools: [
    {
      name: "web_search",
      description:
        "Search the web for current information. Use this when the prompt requires real-time or recent data.",
      parameterSchema: objectSchema({ query: stringField("Search query") }, [
        "query",
      ]),
      examples: [
        {
          title: "Find recent news",
          input: { query: "latest 10-K filing for AAPL" },
        },
      ],
    },
  ],
};

// #1050: platform help as a pack a station attaches, rather than a system
// tool every session carries. Free and in every tier (`ALWAYS_ENTITLED_PACKS`),
// so attaching it is a choice about the station, never about the plan.
const HELP_PACK: BuiltinToolpackSpec = {
  slug: "help",
  name: "Help",
  description:
    "Answers questions about how Portals works — portals, stations, connectors, entities, tool packs and pinned results — with links into Help.",
  iconSlug: "HelpOutline",
  tools: [
    {
      name: "platform_help",
      description:
        "Answer a question about **Portals AI itself** (what portals, stations, connectors, entities, tool packs or pinned results are, how to do things, what to do when something goes wrong, which functions it offers) from the help content. Pass the user's `question` and a few topic words as `keywords`. The user sees a help block quoting the best entries; fetch further `candidates` with `entryIds`. **Not a data-query tool**: it knows nothing about the user's organization. Use the data tools for their data, and `station_context` for why answers come back empty.",
      parameterSchema: objectSchema({
        question: stringField(
          "The user's question about the product, verbatim. Omit for the Getting Started entries."
        ),
        keywords: stringField(
          'A few topic words for what the question is about, separated by spaces (e.g. "upload spreadsheet csv"). Ranked with the question, at lower weight.'
        ),
        entryIds: stringArrayField(
          "Up to 5 entry ids (`<surface>:<slug>`) from a previous result's candidates, to fetch those entries."
        ),
      }),
      examples: [
        {
          title: "Ask what a tool pack is",
          input: { question: "What is a tool pack?" },
        },
      ],
    },
  ],
};

/**
 * Starting a bulk action (#1304), shared by `entity_management` (records) and
 * `member_management` (members and invitations): one definition, so a
 * session with both gets a single `bulk_action_start`. It runs the service
 * `POST /api/bulk-actions` runs, which checks the action's own permission.
 */
const BULK_ACTION_START_TOOL: ToolpackToolSpec = {
  name: "bulk_action_start",
  description:
    "Starts a background job applying one action to many rows: delete or edit records (by ids, up to 500, or every record matching a filter), add or remove a role for members, remove members, or revoke or resend invitations. Use it for more than 100 records, a filtered set, or several members or invitations; entity_record_update/delete stay for a few named records. Confirm with the user first, stating the action and the count. It returns a jobId and a progress widget at once; rows it may not change are skipped and counted, not failed. Needs the action's own permission (write on the entity; member.role.assign, member.remove or member.invite).",
  parameterSchema: objectSchema(
    {
      actionId: enumField(
        [
          "entity_record.delete",
          "entity_record.edit",
          "member.add_role",
          "member.remove_role",
          "member.remove",
          "invitation.revoke",
          "invitation.resend",
        ],
        "The action; each takes its own input"
      ),
      target: objectSchema(
        {
          kind: enumField(
            ["entity_record", "member", "invitation"],
            "What the action runs over; it must match the action"
          ),
          connectorEntityId: stringField(
            "entity_record only: the entity whose records change"
          ),
        },
        ["kind"]
      ),
      selection: objectSchema(
        {
          kind: enumField(
            ["ids", "filter"],
            "Named ids, or (records only) every record matching a filter"
          ),
          ids: stringArrayField(
            "ids: 1–500 record ids, member user ids or invitation ids"
          ),
          filter: {
            type: "object",
            description:
              "filter: a filter expression over normalizedKeys; omit for every record",
          },
          search: stringField("filter: a text search, as the records list's"),
          isValid: booleanField(
            "filter: only valid (true) or invalid (false) records"
          ),
        },
        ["kind"]
      ),
      input: {
        type: "object",
        description:
          "The action's input: edit takes { data: { normalizedKey: value } }, add/remove role { roleSlug }, resend { sendEmail }; the rest {}",
      },
    },
    ["actionId", "target", "selection"]
  ),
};

const ENTITY_MANAGEMENT_PACK: BuiltinToolpackSpec = {
  slug: "entity_management",
  name: "Entity Management",
  description:
    "Create, update, and delete entity records, connector entities, and field mappings on stations whose connectors permit writes. Each tool accepts 1–100 items per call.",
  iconSlug: "Hub",
  tools: [
    {
      name: "entity_record_create",
      description:
        "Creates entity records (1–100). A geometry field takes a GeoJSON geometry or null; anything else fails the whole call. Needs write permission on the entity; read alone is refused.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField("Target connector entity"),
                sourceId: stringField(
                  "Optional source id; auto-generated if omitted"
                ),
                data: {
                  type: "object",
                  description:
                    "Record data keyed by each column's `normalizedKey` from `station_context`",
                },
              },
              required: ["connectorEntityId", "data"],
            },
            description: "1–100 records to create.",
          },
        },
        ["items"]
      ),
      examples: [
        {
          title: "Insert a single customer record",
          input: {
            items: [
              {
                connectorEntityId: "ce_123",
                data: { email: "alice@example.com", name: "Alice" },
              },
            ],
          },
        },
      ],
    },
    {
      name: "entity_record_update",
      description:
        "Updates entity records (1–100); to set the same values on more, or on every record matching a filter, use bulk_action_start. A geometry field takes a GeoJSON geometry or null; anything else fails the whole call. Needs write permission on the record's entity, whoever created the record.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField(
                  "The connector entity the record belongs to"
                ),
                entityRecordId: stringField("The record id to update"),
                data: {
                  type: "object",
                  description:
                    "Updated record data keyed by each column's `normalizedKey` from `station_context`",
                },
              },
              required: ["connectorEntityId", "entityRecordId", "data"],
            },
          },
        },
        ["items"]
      ),
    },
    {
      name: "entity_record_delete",
      description:
        "Deletes entity records (1–100); for more, or every record matching a filter, use bulk_action_start. Needs write permission on the record's entity, whoever created the record.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField(
                  "The connector entity the record belongs to"
                ),
                entityRecordId: stringField("The record id to delete"),
              },
              required: ["connectorEntityId", "entityRecordId"],
            },
            description: "1–100 records to delete.",
          },
        },
        ["items"]
      ),
    },
    {
      name: "connector_entity_create",
      description:
        "Creates connector entities (1–100) under attached connector instances. An existing key is refused; use `connector_entity_update`. Needs write permission on the connector instance; read alone is refused.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorInstanceId: stringField("Target connector instance"),
                key: stringField(
                  "Unique key for the entity (lowercase letters, digits, underscores)"
                ),
                label: stringField("Entity label"),
              },
              required: ["connectorInstanceId", "key", "label"],
            },
          },
        },
        ["items"]
      ),
    },
    {
      name: "connector_entity_update",
      description:
        "Updates one or more connector entities' labels. Accepts 1–100 items. Needs write permission on the entity.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField("Connector entity id"),
                label: stringField("New label"),
              },
              required: ["connectorEntityId", "label"],
            },
          },
        },
        ["items"]
      ),
    },
    {
      name: "connector_entity_delete",
      description:
        "Deletes connector entities (1–100) with their field mappings, tags, group memberships and curated views. The records are removed in the background by the job in recordsJobId. Needs delete permission on the entity and write permission on its connector instance.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField("Connector entity id"),
              },
              required: ["connectorEntityId"],
            },
            description: "1–100 entities to delete.",
          },
        },
        ["items"]
      ),
    },
    {
      name: "field_mapping_create",
      description:
        "Creates field mappings from source fields to column definitions (1–100). An existing key is refused; use `field_mapping_update`. Take `columnDefinitionId`s from `station_context`'s `columnDefinitions`, and map an entity's columns before creating records, or they won't be queryable. Needs write permission on the entity; read alone is refused.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                connectorEntityId: stringField("Connector entity"),
                columnDefinitionId: stringField("Column definition"),
                sourceField: stringField("Source field name"),
                isPrimaryKey: booleanField("Mark as primary key"),
                normalizedKey: stringField(
                  "Key the mapped value is stored under (lowercase letters, digits, underscores)"
                ),
                required: booleanField("Whether the field is required"),
                defaultValue: stringField(
                  "Default fill value when the source value is missing"
                ),
                format: stringField("Per-source parse format"),
                enumValues: stringArrayField("Allowed values"),
              },
              required: [
                "connectorEntityId",
                "columnDefinitionId",
                "sourceField",
                "normalizedKey",
              ],
            },
          },
        },
        ["items"]
      ),
    },
    {
      name: "field_mapping_update",
      description:
        "Updates field mappings (1–100). A normalizedKey a curated view's filter uses can't be renamed: edit the filter first. Needs write permission on the mapping's entity, whoever created the mapping.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                fieldMappingId: stringField("Field mapping id"),
                sourceField: stringField("New source field name"),
                isPrimaryKey: booleanField("Primary key flag"),
                normalizedKey: stringField(
                  "Key the mapped value is stored under (lowercase letters, digits, underscores)"
                ),
                required: booleanField("Whether the field is required"),
                defaultValue: stringField(
                  "Default fill value when the source value is missing"
                ),
                format: stringField("Per-source parse format"),
                enumValues: stringArrayField("Allowed values"),
              },
              required: ["fieldMappingId"],
            },
          },
        },
        ["items"]
      ),
    },
    {
      name: "field_mapping_delete",
      description:
        "Deletes field mappings (1–100) and their group memberships. A mapping a curated view projects or filters on can't be deleted: edit or delete the view first. Needs write permission on the mapping's entity, whoever created the mapping.",
      parameterSchema: objectSchema(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                fieldMappingId: stringField("Field mapping id"),
              },
              required: ["fieldMappingId"],
            },
            description: "1–100 mappings to delete.",
          },
        },
        ["items"]
      ),
    },
    {
      name: "transform_entity_records",
      description:
        'Run a per-record transform across a source entity and upsert the results into one or more target entities. Use it for writes of 100 or more records, where `entity_record_create` in a loop would exhaust your context. It returns a jobId and ETA at once; the user sees a progress widget and the chat is locked until the job ends. Express the derivation as a SQL projection in `expression.value` (e.g. `ST_Area(geometry::geography) / 4047 AS acreage`) and land each alias with a `writes[]` entry: the target wide-column in `column`, the alias in `valueFrom: { kind: "sql_alias", alias }`. **Expensive tools:** when `expression.kind === \'tool\'` and the tool is `costHint: "expensive"`, the first call is rejected with `BULK_DISPATCH_COST_NOT_ACKNOWLEDGED` and a cost estimate. Tell the user the cost, ask whether to proceed, and end your turn. Retry with `acknowledgeCost: true` only after they reply: a retry in the same turn is refused. To retry failed records (the failures table\'s retry button asks for this), call again with the same inputs and a `sourceFilter` scoped to the failed source keys; never re-run the whole job. Needs write permission on every target entity and read permission on the source.',
      parameterSchema: objectSchema(
        {
          sourceConnectorEntityId: stringField(
            "The source entity whose records are transformed (read-only, and locked for the duration of the job)."
          ),
          expression: {
            type: "object",
            description:
              'The per-record derivation. `kind: "sql"` carries a SQL projection in `value` whose aliases each `writes[].valueFrom` names; `kind: "tool"` carries a tool `ref` (+ optional `args`). Both carry a `writes[]` array mapping each derived value into a target wide-column.',
          },
          keyField: stringField("Upsert key on the target's `source_id`."),
          batchSize: integerField(
            "Records per batch (default 1000, max 10000)."
          ),
          acknowledgeCost: booleanField(
            "Set true to proceed past the expensive-tool confirmation gate. Only after the user has confirmed."
          ),
          sourceFilter: {
            type: "object",
            description: "Optional WHERE filter on the source rows.",
            properties: {
              whereSqlFragment: stringField(
                "SQL WHERE fragment scoping which source rows are transformed."
              ),
            },
            required: ["whereSqlFragment"],
          },
        },
        ["sourceConnectorEntityId", "expression", "keyField"]
      ),
    },
    BULK_ACTION_START_TOOL,
  ],
};

const statementItemSchema = {
  type: "object",
  properties: {
    effect: { type: "string", enum: ["allow", "deny"] },
    verb: stringField("The action, e.g. read / write / delete / share"),
    resourceType: stringField("The resource type the statement governs"),
    resourceId: {
      type: ["string", "null"],
      description: "null = class-level (all of the type); an id = one instance",
    },
    condition: {
      type: ["string", "null"],
      description:
        "Ownership scope, e.g. created_by_caller; null = unconditional",
    },
  },
  required: ["effect", "verb", "resourceType", "resourceId", "condition"],
};

const granteeSchema = {
  type: "object",
  description:
    "Who to share with: a member, the team, a group or a role; find them with share_grantee_search",
  properties: {
    type: { type: "string", enum: ["user", "team", "group", "role"] },
    userId: stringField("Required when type is 'user'"),
    groupId: stringField("Required when type is 'group'"),
    roleId: stringField("Required when type is 'role'"),
  },
  required: ["type"],
};

/**
 * The org's member roster (#629), shared by `rbac_management` and
 * `view_management` (#645): one definition listed in both packs, so a session
 * with both gets a single `member_list`. Reading the roster needs only org
 * membership (`SeatService.listMembers`, #621).
 */
const MEMBER_LIST_TOOL: ToolpackToolSpec = {
  name: "member_list",
  description:
    "Lists the members with userId, email, name, system roles, role slugs and group ids. Use it to resolve a person to a userId, and to read a member's current roles or groups before replacing them.",
  parameterSchema: objectSchema({}),
};

/**
 * Who to share with (#845), shared by `rbac_management` and
 * `view_management`: one definition, so a session with both gets a single
 * `share_grantee_search`. Needs only org membership; a group or role the
 * caller can't read is absent (`ShareGranteeService`).
 */
const SHARE_GRANTEE_SEARCH_TOOL: ToolpackToolSpec = {
  name: "share_grantee_search",
  description:
    "Finds who to share with by name or email: the team, members, groups and roles. Pass an option's `grantee` as-is to grant_share or curated_view_share. If several match, ask which one.",
  parameterSchema: objectSchema(
    {
      query: stringField("A name or email to match; empty lists the first few"),
      limit: { type: "integer", minimum: 1, maximum: 50 },
    },
    ["query"]
  ),
};

/**
 * Setting a member's roles (#629), shared by `rbac_management` and
 * `member_management` (#847): one definition, so a session with both gets a
 * single `member_set_roles`. Needs `member.role.assign`, not custom-RBAC
 * entitlement (`SeatService.setMemberRoles`).
 */
const MEMBER_SET_ROLES_TOOL: ToolpackToolSpec = {
  name: "member_set_roles",
  description:
    "Sets a member's roles by slug, replacing their current roles. Read the current set first and pass the complete intended set, not just the addition. A member keeps at least one system role. Needs member.role.assign.",
  parameterSchema: objectSchema(
    {
      userId: stringField("The member's user id"),
      roleSlugs: stringArrayField(
        "The complete set of role slugs to assign (≥1); it replaces the member's current roles, which member_list returns as roleSlugs"
      ),
    },
    ["userId", "roleSlugs"]
  ),
};

/**
 * RBAC management pack (#629) — the agent-facing companion to the RBAC admin UI
 * (`AccessAuthoring` + `ShareDialog`). Mirrors what the UI lets an admin do:
 * policy / role / group CRUD, group membership, member role + group assignment,
 * and object sharing. Every tool routes to a self-gating RBAC service; a caller
 * without the capability (or the org without custom-RBAC entitlement) gets a
 * surfaced `TOOL_PERMISSION_DENIED`. Hand-authored to match the `Tool` classes in
 * `apps/api/src/tools/rbac/*`.
 */
const RBAC_MANAGEMENT_PACK: BuiltinToolpackSpec = {
  slug: "rbac_management",
  name: "Access & Roles",
  description:
    "Manage the organization's access model in a session: create and edit permission policies, roles, and groups; set group membership; assign members' roles and groups; and share stations and pins. Requires custom-RBAC entitlement and the member.role.assign capability for changes.",
  iconSlug: "AdminPanelSettings",
  tools: [
    {
      name: "policy_list",
      description:
        "Lists the organization's permission policies (system and custom), each with its statements. Use this to discover policy ids before attaching them to a role or group.",
      parameterSchema: objectSchema({}),
      examples: [
        {
          title: "List policies before building a role",
          input: {},
          output: {
            policies: [
              {
                id: "pol_123",
                name: "Read all stations",
                kind: "custom",
                statements: [
                  {
                    effect: "allow",
                    verb: "read",
                    resourceType: "station",
                    resourceId: null,
                    condition: null,
                  },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      name: "policy_create",
      description:
        "Creates a custom permission policy from one or more allow/deny statements. Each statement grants or denies a verb on a resource type (optionally a specific instance, optionally owner-scoped). Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          name: stringField("Policy name"),
          description: {
            type: ["string", "null"],
            description: "Optional description",
          },
          statements: {
            type: "array",
            items: statementItemSchema,
            description: "One or more statements (≥1).",
          },
        },
        ["name", "statements"]
      ),
    },
    {
      name: "policy_update",
      description:
        "Replaces a custom policy's name, description, and full statement set. System policies are immutable. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          id: stringField("Id of the custom policy to update"),
          name: stringField("Policy name"),
          description: {
            type: ["string", "null"],
            description: "Optional description",
          },
          statements: {
            type: "array",
            items: statementItemSchema,
            description: "The replacement statement set (≥1).",
          },
        },
        ["id", "name", "statements"]
      ),
    },
    {
      name: "policy_delete",
      description:
        "Deletes a custom permission policy. System policies cannot be deleted. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        { id: stringField("Id of the custom policy to delete") },
        ["id"]
      ),
    },
    {
      name: "role_list",
      description:
        "Lists the organization's roles (system and custom) with each role's stable assignment slug and attached policy ids. Use this to discover role slugs before assigning them to a member.",
      parameterSchema: objectSchema({}),
    },
    {
      name: "role_create",
      description:
        "Creates a custom role bundling a set of existing policies (by id). Members assigned the role inherit its policies. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          name: stringField("Role name"),
          policyIds: stringArrayField("Ids of the policies the role bundles"),
        },
        ["name", "policyIds"]
      ),
    },
    {
      name: "role_update",
      description:
        "Replaces a custom role's name and its attached policy set. System roles are immutable. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          id: stringField("Id of the custom role to update"),
          name: stringField("Role name"),
          policyIds: stringArrayField("The replacement policy id set"),
        },
        ["id", "name", "policyIds"]
      ),
    },
    {
      name: "role_delete",
      description:
        "Deletes a custom role. System roles cannot be deleted. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        { id: stringField("Id of the custom role to delete") },
        ["id"]
      ),
    },
    {
      name: "group_list",
      description:
        "Lists the organization's groups with each group's attached policy ids and live member count. Use this to discover group ids before setting a member's groups.",
      parameterSchema: objectSchema({}),
    },
    {
      name: "group_create",
      description:
        "Creates a group that bundles a set of existing policies (by id); members of the group inherit them. Membership is set separately with group_set_members. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          name: stringField("Group name"),
          description: {
            type: ["string", "null"],
            description: "Optional description",
          },
          policyIds: stringArrayField("Ids of the policies the group bundles"),
        },
        ["name", "policyIds"]
      ),
    },
    {
      name: "group_update",
      description:
        "Replaces a group's name, description, and attached policy set. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          id: stringField("Id of the group to update"),
          name: stringField("Group name"),
          description: {
            type: ["string", "null"],
            description: "Optional description",
          },
          policyIds: stringArrayField("The replacement policy id set"),
        },
        ["id", "name", "policyIds"]
      ),
    },
    {
      name: "group_delete",
      description:
        "Deletes a group. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        { id: stringField("Id of the group to delete") },
        ["id"]
      ),
    },
    {
      name: "group_set_members",
      description:
        "Sets a group's complete membership (the passed user ids replace the current members). Read the current set first (the current members are the `member_list` entries whose `groupIds` include this group) and pass the complete intended set, not just the addition. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          id: stringField("Id of the group whose membership to set"),
          userIds: stringArrayField("The complete set of member user ids"),
        },
        ["id", "userIds"]
      ),
    },
    MEMBER_LIST_TOOL,
    SHARE_GRANTEE_SEARCH_TOOL,
    MEMBER_SET_ROLES_TOOL,
    {
      name: "member_set_groups",
      description:
        "Sets a member's complete group membership (the passed group ids replace their current groups). Read the current set first and pass the complete intended set, not just the addition. Needs custom RBAC on the plan and member.role.assign.",
      parameterSchema: objectSchema(
        {
          userId: stringField("The member's user id"),
          groupIds: stringArrayField("The complete set of group ids"),
        },
        ["userId", "groupIds"]
      ),
    },
    {
      name: "grant_share",
      description:
        "Shares a station, pin, or curated view with a member, the whole team, a group or a role (find them with share_grantee_search) at read or read-write access; read-write never conveys delete. It replaces that principal's share on the object: the result's `replaced` names the access it replaced, or is null. To undo, share again at `replaced`, passing `expectedAccess` set to the access your share set, only when undoing. A refusal with `GRANT_SHARE_CHANGED` means the share changed since: tell the person, don't retry. The caller must be able to share the object.",
      parameterSchema: objectSchema(
        {
          resourceType: {
            type: "string",
            enum: ["station", "pin", "curated_view"],
          },
          resourceId: stringField("The object to share"),
          grantee: granteeSchema,
          access: { type: "string", enum: ["read", "read-write"] },
          expectedAccess: enumField(
            ["read", "read-write", "none"],
            "Only when undoing: the access your own earlier share set (read, read-write, or none). The change is refused if the grantee's access has changed since."
          ),
        },
        ["resourceType", "resourceId", "grantee", "access"]
      ),
    },
    {
      name: "grant_revoke",
      description:
        "Revokes a share: every access a principal holds on the object through that grant. To undo a grant_share whose `replaced` named an access, call grant_share at that access instead; revoke only when `replaced` was null. If an undo's revoke answers `GRANT_NOT_FOUND`, the share changed after yours: tell the person, and don't look it up again to revoke it. The caller must be able to share the object.",
      parameterSchema: objectSchema(
        {
          grantId: stringField(
            "Id of the grant (share) to revoke, from grant_list"
          ),
        },
        ["grantId"]
      ),
    },
    {
      name: "grant_list",
      description:
        "Lists who a station, pin, or curated view is shared with and at what access. Use this to discover grant ids before revoking a share.",
      parameterSchema: objectSchema(
        {
          resourceType: {
            type: "string",
            enum: ["station", "pin", "curated_view"],
          },
          resourceId: stringField("The shared object's id"),
        },
        ["resourceType", "resourceId"]
      ),
    },
  ],
};

/** A structured row filter (a `FilterGroup`) in a tool's JSON schema. */
const viewFilterField = (description: string) => ({
  type: ["object", "null"],
  description,
  properties: {
    combinator: { type: "string", enum: ["and", "or"] },
    conditions: {
      type: "array",
      items: { type: "object" },
      description:
        "Each { field: <column key>, operator, value }, or a nested group",
    },
  },
  required: ["combinator", "conditions"],
});

const curatedViewIdField = stringField(
  "Id of the curated view, from curated_view_list"
);

/**
 * View management pack (#645) — the agent-facing companion to the Views page:
 * list, read, create, edit, delete and share curated views. Each tool routes
 * to `CuratedViewService` / `GrantService`, which run the same checks as the
 * REST routes; a refusal surfaces as `TOOL_PERMISSION_DENIED` (gate catch-403)
 * or `TOOL_TARGET_NOT_FOUND`. `curated_view_attach` / `curated_view_detach`
 * (#1036) attach views to a station — the session's own by default — through
 * the attach routes' own path, so a view can be queried the turn it's
 * created. Hand-authored to match the `Tool` classes in
 * `apps/api/src/tools/curated-views/*`.
 */
const VIEW_MANAGEMENT_PACK: BuiltinToolpackSpec = {
  slug: "view_management",
  name: "Curated Views",
  description:
    "Manage curated views in a session: list and inspect views, find the entities and columns a view can use, create and edit a view's columns and row filter, delete views, and share them, and attach or detach them on stations, this session's included, so a view can be queried right after it's created. Changes follow the caller's own permissions on each view and station.",
  iconSlug: "Layers",
  tools: [
    {
      name: "curated_view_list",
      description:
        "Lists the curated views the user can read, by label, with id, key, label, entity, whether it filters rows or selects columns, and the user's capabilities on it. Use it to find a view's id before reading, editing, deleting or sharing it.",
      parameterSchema: objectSchema({
        search: stringField("Match views whose label contains this text"),
        connectorEntityId: stringField("Only views over this connector entity"),
        limit: integerField("Page size, 1-100 (default 25)"),
        offset: integerField("Rows to skip (default 0)"),
      }),
      examples: [
        {
          title: "Find a view before editing it",
          input: { search: "NE" },
          output: {
            curatedViews: [
              {
                id: "cv_123",
                key: "ne_accounts",
                label: "NE accounts",
                entity: { key: "accounts", label: "Accounts" },
                filtered: true,
                projected: true,
                capabilities: {
                  read: true,
                  write: true,
                  delete: true,
                  share: true,
                },
              },
            ],
            total: 1,
            limit: 25,
            offset: 0,
          },
        },
      ],
    },
    {
      name: "curated_view_get",
      description:
        "Reads one curated view: key, label, description, entity, projected columns (none means all), its row filter (only if the user can edit it), the user's capabilities, and who it is shared with (only if the user can share it).",
      parameterSchema: objectSchema({ curatedViewId: curatedViewIdField }, [
        "curatedViewId",
      ]),
    },
    {
      name: "curated_view_entity_list",
      description:
        "Lists the connector entities the user can read, by label, with id, key, label, connector and columns (key, label, type; a column's `key` is its `normalizedKey`): the `connectorEntityId` and columns for curated_view_create, including entities with no view on this station. To query an entity, create a view on it and attach it with curated_view_attach.",
      parameterSchema: objectSchema({
        search: stringField(
          "Match entities whose key or label contains this text"
        ),
        limit: integerField("Page size, 1-100 (default 25)"),
        offset: integerField("Rows to skip (default 0)"),
      }),
    },
    {
      name: "curated_view_create",
      description:
        "Creates a curated view over one connector entity: a unique key, a label, optionally its columns (by `normalizedKey`) and a row filter (structured or advanced SQL, not both). Attach it with curated_view_attach to query it in this session. The user must be allowed to create views and read the entity.",
      parameterSchema: objectSchema(
        {
          connectorEntityId: stringField(
            "Id of the connector entity the view reads"
          ),
          key: stringField(
            "Unique key for the view in the organization; it becomes the view's queryable name"
          ),
          label: stringField("Display name of the view"),
          description: stringField("What the view is for"),
          filter: viewFilterField(
            "A structured row filter (a FilterGroup over columns by `normalizedKey`)"
          ),
          filterSql: stringField(
            "An advanced SQL row filter over columns by `normalizedKey`, instead of `filter`. Needs a plan with advanced view filters"
          ),
          columns: stringArrayField(
            "The columns the view shows, by `normalizedKey` from `station_context`, in order; omit for all columns"
          ),
        },
        ["connectorEntityId", "key", "label"]
      ),
    },
    {
      name: "curated_view_update",
      description:
        "Edits a curated view: its label, description, row filter (structured or SQL; setting one clears the other) or the full set of columns it shows. Its key and entity can't change. The user must be allowed to edit the view, and to read its entity to change its columns or filter.",
      parameterSchema: objectSchema(
        {
          curatedViewId: curatedViewIdField,
          label: stringField("New display name"),
          description: stringField("New description"),
          filter: viewFilterField(
            "A structured row filter; setting it clears any SQL filter, null removes it"
          ),
          filterSql: stringField(
            "An advanced SQL row filter; setting it clears any structured filter, null removes it"
          ),
          columns: stringArrayField(
            "The full set of columns the view shows, by `normalizedKey` from `station_context`, replacing the current set; [] for all columns"
          ),
        },
        ["curatedViewId"]
      ),
    },
    {
      name: "curated_view_delete",
      description:
        "Deletes a curated view. It is detached from every station and its shares are removed; the result counts what was removed. The user must be allowed to delete the view.",
      parameterSchema: objectSchema({ curatedViewId: curatedViewIdField }, [
        "curatedViewId",
      ]),
    },
    {
      name: "curated_view_share",
      description:
        "Shares a curated view with a member, the whole team, a group or a role (find them with share_grantee_search) at read or read-write access, replacing that grantee's share (the result's `replaced` names the access it replaced, or is null), or stops sharing with access \"none\". To undo, share again at `replaced`, passing `expectedAccess` set to the access your share set, only when undoing. A refusal with `GRANT_SHARE_CHANGED` means the share changed since: tell the person, don't retry. The user must be allowed to share the view, and can't give access they don't have.",
      parameterSchema: objectSchema(
        {
          curatedViewId: curatedViewIdField,
          grantee: granteeSchema,
          access: enumField(
            ["read", "read-write", "none"],
            "read, read-write (never conveys delete), or none to stop sharing with the grantee"
          ),
          expectedAccess: enumField(
            ["read", "read-write", "none"],
            "Only when undoing: the access your own earlier share set (read, read-write, or none). The change is refused if the grantee's access has changed since."
          ),
        },
        ["curatedViewId", "grantee", "access"]
      ),
    },
    {
      name: "station_list",
      description:
        "Lists the stations the user can see, by name, with id, name, description, whether it's this session's, the user's capabilities (write means they can attach views), its tool packs (check for data_query before attaching a view the user wants to query there) and its attached views. Use it to find a station's id for curated_view_attach or curated_view_detach.",
      parameterSchema: objectSchema({
        search: stringField("Match stations whose name contains this text"),
        limit: integerField("Page size, 1-100 (default 25)"),
        offset: integerField("Rows to skip (default 0)"),
      }),
    },
    {
      name: "curated_view_attach",
      description:
        "Attaches curated views to a station, this session's unless you name another with stationId (from station_list). Attached here, a view can be queried with sql_query in the same turn: its key is the table and each column's wideColumnName the column. The user must be able to read every view and edit the station; otherwise nothing is attached. A view already attached is reported, not an error.",
      parameterSchema: objectSchema(
        {
          curatedViewIds: stringArrayField(
            "Ids of the views to attach (1-25), from curated_view_list or curated_view_create"
          ),
          stationId: stringField(
            "The station to attach to, from station_list. Omit it to attach to this session's station"
          ),
        },
        ["curatedViewIds"]
      ),
    },
    {
      name: "curated_view_detach",
      description:
        "Detaches curated views from a station, this session's unless you name another with stationId (from station_list). The views aren't changed; sessions there stop seeing them. The user must be allowed to edit the station. A view that isn't attached is reported, not an error.",
      parameterSchema: objectSchema(
        {
          curatedViewIds: stringArrayField("Ids of the views to detach (1-25)"),
          stationId: stringField(
            "The station to detach from, from station_list. Omit it for this session's station"
          ),
        },
        ["curatedViewIds"]
      ),
    },
    // Shared with rbac_management, to resolve "share with Jane" to a userId.
    MEMBER_LIST_TOOL,
    SHARE_GRANTEE_SEARCH_TOOL,
  ],
};

// ── Tags (#1071) ──────────────────────────────────────────────────────

/** One taggable object, named by its type and id. */
const tagTargetField = (description: string) => ({
  type: "object",
  description,
  properties: {
    type: enumField(
      [...TAG_TARGET_TYPES],
      "The object's type: entity, station, pin (a pinned result), connector_instance or curated_view"
    ),
    id: stringField("The object's id"),
  },
  required: ["type", "id"],
});

/** `tag_assign` / `tag_unassign`: tags by id, objects by type and id. */
const tagAssignmentSchema = () =>
  objectSchema(
    {
      tagIds: stringArrayField("Ids of the tags, from tag_list (1-10)"),
      targets: {
        type: "array",
        description: "The objects, each { type, id } (1-50)",
        items: tagTargetField("One object"),
      },
    },
    ["tagIds", "targets"]
  );

const TAG_MANAGEMENT_PACK: BuiltinToolpackSpec = {
  slug: "tag_management",
  name: "Tags",
  description:
    "Manage tags in a session: list, create, edit and delete tags, and add or remove them on entities, stations, pinned results, connectors and views. Changes follow the caller's own permissions on each tag and object.",
  iconSlug: "LocalOffer",
  tools: [
    {
      name: "tag_list",
      description:
        "Lists the tags the user can read, by name, with id, name, color and description; with a `target` object, the tags on it, each with its assignmentId. Use it to find a tag's id before adding, removing, editing or deleting it.",
      parameterSchema: objectSchema({
        search: stringField(
          "Match tags whose name or description contains this text"
        ),
        target: tagTargetField(
          "List the tags on this object instead of the catalog"
        ),
        limit: integerField("Page size, 1-100 (default 25)"),
        offset: integerField("Rows to skip (default 0)"),
      }),
      examples: [
        {
          title: "Find a tag before applying it",
          input: { search: "finance" },
          output: {
            tags: [
              {
                id: "tag_123",
                name: "Finance",
                color: "#2563EB",
                description: null,
                sourcePortalId: null,
              },
            ],
            total: 1,
          },
        },
      ],
    },
    {
      name: "tag_target_list",
      description:
        "Lists objects of one type the user can read, by name, with type, id and name. Use it to find an object's id before adding or removing tags on it.",
      parameterSchema: objectSchema(
        {
          type: enumField(
            [...TAG_TARGET_TYPES],
            "The object type: entity, station, pin (a pinned result), connector_instance or curated_view"
          ),
          search: stringField(
            "Match objects whose name contains this text (for views and entities, the label or key)"
          ),
          limit: integerField("Page size, 1-100 (default 25)"),
          offset: integerField("Rows to skip (default 0)"),
        },
        ["type"]
      ),
      examples: [
        {
          title: "Find a view to tag",
          input: { type: "curated_view", search: "revenue" },
          output: {
            targets: [{ type: "curated_view", id: "cv_1", name: "Q4 revenue" }],
            total: 1,
          },
        },
      ],
    },
    {
      name: "tag_create",
      description:
        "Creates a tag: a name unique in the organization, and optionally a color (hex, e.g. #2563EB) and a description. Create one only when the user asks for a new tag. The user must be allowed to create tags.",
      parameterSchema: objectSchema(
        {
          name: stringField("The tag's name, unique in the organization"),
          color: stringField("A hex color such as #2563EB"),
          description: stringField("What the tag is for"),
        },
        ["name"]
      ),
    },
    {
      name: "tag_update",
      description:
        "Changes a tag's name, color or description (at least one). The user must be allowed to edit that tag.",
      parameterSchema: objectSchema(
        {
          tagId: stringField("Id of the tag, from tag_list"),
          name: stringField("A new name, unique in the organization"),
          color: stringField("A new hex color such as #2563EB"),
          description: stringField("A new description"),
        },
        ["tagId"]
      ),
    },
    {
      name: "tag_delete",
      description:
        "Deletes a tag and removes it from every object that carries it. The result counts, per object type, the objects it came off that the user can read. The user must be allowed to delete that tag.",
      parameterSchema: objectSchema(
        { tagId: stringField("Id of the tag, from tag_list") },
        ["tagId"]
      ),
    },
    {
      name: "tag_assign",
      description:
        "Adds tags (from tag_list) to objects, each { type, id }. Objects of different types can go in one call (up to 10 tags and 50 objects). If the user can't edit any one object, nothing is applied. Each pair reports assigned or already_assigned.",
      parameterSchema: tagAssignmentSchema(),
      examples: [
        {
          title: "Tag an entity and a view in one call",
          input: {
            tagIds: ["tag_123"],
            targets: [
              { type: "entity", id: "ent_1" },
              { type: "curated_view", id: "cv_1" },
            ],
          },
          output: {
            success: true,
            results: [
              {
                type: "entity",
                id: "ent_1",
                tagId: "tag_123",
                status: "assigned",
              },
              {
                type: "curated_view",
                id: "cv_1",
                tagId: "tag_123",
                status: "already_assigned",
              },
            ],
          },
        },
      ],
    },
    {
      name: "tag_unassign",
      description:
        "Removes tags (from tag_list) from objects, each { type, id }. Objects of different types can go in one call (up to 10 tags and 50 objects). If the user can't edit any one object, nothing is removed. Each pair reports removed or not_assigned.",
      parameterSchema: tagAssignmentSchema(),
    },
  ],
};

/**
 * Member management pack (#847): the roster half of Settings → Members, for
 * the agent. Every tool wraps the `SeatService` method the Settings routes
 * call, so it refuses what Settings refuses. Entitled on every plan
 * (`ALWAYS_ENTITLED_PACKS`): access is decided by permissions, not by plan.
 * Invitations come back as `invitation` blocks with a "Get invite link"
 * button; no result carries the link. Hand-authored to match the `Tool`
 * classes in `apps/api/src/tools/rbac/{member,invitation}.tool.ts`.
 */
const MEMBER_MANAGEMENT_PACK: BuiltinToolpackSpec = {
  slug: "member_management",
  name: "Members",
  description:
    "Manage the organization's members in a session: invite people, show, list and revoke pending invitations, remove members, set members' roles, and check seat usage. Available on every plan; each action needs its permission (member.invite, member.remove, member.role.assign).",
  iconSlug: "GroupAdd",
  tools: [
    {
      name: "member_invite",
      description:
        "Invites someone by email with a system role (admin or member). When the server can send email, the invitation is emailed to them unless sendEmail is false, and the result's emailDelivery.status says whether it was (sent, failed, rate_limited, or not_requested when email is off). The user also sees the invitation as a block with a button that generates a link to share; the result never contains a link. Refuses an existing member, an already-pending invitation (show it with invitation_show instead) and a full seat count. Needs member.invite.",
      parameterSchema: objectSchema(
        {
          email: stringField("The invitee's email address"),
          role: enumField(
            ["admin", "member"],
            "The system role they receive on accepting"
          ),
          sendEmail: booleanField(
            "false only when the user asks not to email the invitee; omit it otherwise"
          ),
        },
        ["email", "role"]
      ),
      examples: [
        {
          title: "Invite a colleague as a member",
          input: { email: "alice@example.com", role: "member" },
          output: {
            type: "invitation",
            invitationId: "inv_1",
            email: "alice@example.com",
            role: "member",
            status: "pending",
            expiresAt: 1767225600000,
          },
        },
      ],
    },
    MEMBER_LIST_TOOL,
    MEMBER_SET_ROLES_TOOL,
    {
      name: "invitation_list",
      description:
        "Lists the organization's pending invitations: id, email, role and expiry. Needs member.invite.",
      parameterSchema: objectSchema({}),
    },
    {
      name: "invitation_show",
      description:
        "Shows a pending invitation to the user as a block whose button generates a fresh link (which replaces the old one). Use it to reshare an invitation instead of inviting again. Needs member.invite.",
      parameterSchema: objectSchema(
        {
          invitationId: stringField(
            "The invitation's id, from invitation_list"
          ),
        },
        ["invitationId"]
      ),
    },
    {
      name: "invitation_revoke",
      description:
        "Revokes a pending invitation so its link stops working. Needs member.invite.",
      parameterSchema: objectSchema(
        {
          invitationId: stringField(
            "The invitation's id, from invitation_list"
          ),
        },
        ["invitationId"]
      ),
    },
    {
      name: "member_remove",
      description:
        "Removes a member from the organization, with their roles, groups and grants. The last owner can't be removed. Resolve the person with member_list first. Needs member.remove.",
      parameterSchema: objectSchema(
        { userId: stringField("The member's user id, from member_list") },
        ["userId"]
      ),
    },
    {
      name: "seat_usage",
      description:
        "Returns the organization's seat usage: used (members plus pending invitations) and max (the plan's limit; null means unlimited).",
      parameterSchema: objectSchema({}),
    },
    BULK_ACTION_START_TOOL,
  ],
};

// ── Capability matrix ──────────────────────────────────────────────────
//
// Every built-in tool's declared capability (#121 child A), in one place.
// Attached to the pack tools at registry-build time; a missing entry throws
// (the completeness guarantee that the required `capability` field would
// give if declared inline). Capability semantics + refinements live in
// `tool-capability.model.ts`; the disposition rationale is in
// `docs/TOOLPACK_TAXONOMY.spec.md` (the census + the D4 spike).
//
// These drive behaviour: `ToolService` reads them for `alwaysAvailable`, the
// station write gate (`writes`), the lock gate (`locks`), the cost gate
// (`costHint`, `resultKind`) and `TOOL_AUTHORIZATION`.

/** Pure-math: touches no backend, computes over inline params. */
const pureMath = (resultKind: ResultKind = "scalar"): ToolCapability => ({
  pure: true,
  reads: [],
  writes: [],
  consumption: { mode: "none" },
  computeShape: "pure",
  costHint: "free",
  locks: [],
  resultKind,
  production: { kind: "value" },
  alwaysAvailable: false,
});

/** Pure compute consumer over a handed-in dataset. Today the runtime
 *  materializes the handle up to COMPUTE_MAX_ROWS and hard-errors past it
 *  (#114) — i.e. bounded(100k) + onOverflow:error. */
// No tool claims this shape yet, but it is not dead: docs/GIS_TOOLPACK.discovery.md
// names it as the capability shape the spatial tools take, and it sits with its
// siblings (`pureMath`, `streamingReduce`) documenting the
// bounded(100k)+onOverflow:error contract from #114. Deleting it to satisfy a
// linter would drop that design record — attach it to a tool or remove it
// deliberately, not incidentally (#427).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const pureReduce = (
  resultKind: ResultKind,
  costHint: CostHint = "free"
): ToolCapability => ({
  pure: true,
  reads: [],
  writes: [],
  consumption: { mode: "bounded", maxRows: 100_000, onOverflow: "error" },
  computeShape: "reduce",
  costHint,
  locks: [],
  resultKind,
  production: { kind: "value" },
  alwaysAvailable: false,
});

/** Pure single-pass reduce folded over a record stream (#129) — exact at any
 *  N, one batch resident. `streaming` consumption: the cursor delivers the
 *  full ordered set past the in-memory cap, so there is no `onOverflow:error`
 *  ceiling (a >100k keyed source folds rather than throwing). */
const streamingReduce = (
  resultKind: ResultKind,
  costHint: CostHint = "free"
): ToolCapability => ({
  pure: true,
  reads: [],
  writes: [],
  consumption: { mode: "streaming" },
  computeShape: "reduce",
  costHint,
  locks: [],
  resultKind,
  production: { kind: "value" },
  alwaysAvailable: false,
});

/** Pushes its O(N) reduction to the engine — a read — with an O(1) residue
 *  computed in-tool (#130 E2c). Exact at any N, no materialization. `pure` is
 *  false because the pushdown is a read (the coherence schema models
 *  engine-pushdown as reads-bearing, not pure). */
const enginePushdownReduce = (
  resultKind: ResultKind = "scalar",
  costHint: CostHint = "free"
): ToolCapability => ({
  pure: false,
  reads: ["entity_records"],
  writes: [],
  consumption: { mode: "engine-pushdown" },
  computeShape: "reduce",
  costHint,
  locks: [],
  resultKind,
  production: { kind: "value" },
  alwaysAvailable: false,
});

/** Reads the engine (a producer / SQL-pushed read or visualize). Emits a row
 *  set / chart → `rows` (inline small, handle past threshold), except a
 *  `scalar` read (resolve_identity) which is value-delivered. */
const engineRead = (
  resultKind: ResultKind,
  computeShape: ComputeShape
): ToolCapability => ({
  pure: false,
  reads: ["entity_records"],
  writes: [],
  consumption: { mode: "engine-pushdown" },
  computeShape,
  costHint: "free",
  locks: [],
  resultKind,
  production:
    resultKind === "scalar"
      ? { kind: "value" }
      : { kind: "rows", onLarge: "handle" },
  alwaysAvailable: false,
});

/** Synchronous entity write (inline payload; mutates; locks). */
const entityWrite = (writes: string[], locks: string[]): ToolCapability => ({
  pure: false,
  reads: [],
  writes,
  consumption: { mode: "none" },
  computeShape: "mutate",
  costHint: "free",
  locks,
  resultKind: "mutation-result",
  production: { kind: "value" },
  alwaysAvailable: false,
});

/**
 * Control-plane read (`rbac_management` list tools, #629; `view_management`
 * list/get, #645). It hits the backend (so not `pure`) but touches no entity
 * **data plane** — `writes`/`reads` are the entity-kind vocabulary the lock +
 * tool-authorization machinery keys on, and RBAC config and curated views are
 * neither. `resultKind:"scalar"` = the agent consumes the
 * result (to pick an id), not an auto-surfaced data table. `writes:[]` keeps
 * these tools off the per-object gate — they are authorized by their own service.
 */
const rbacRead = (): ToolCapability => ({
  pure: false,
  reads: [],
  writes: [],
  consumption: { mode: "none" },
  computeShape: "scan",
  costHint: "free",
  locks: [],
  resultKind: "scalar",
  production: { kind: "value" },
  alwaysAvailable: false,
});

/**
 * Control-plane mutation (`rbac_management` create/update/delete/assign/
 * share/revoke, #629; `view_management` create/update/delete/share, #645).
 * Like {@link rbacRead} it declares `writes:[]` — the mutation is over the
 * control plane, not the entity data plane, so it is NOT a `TOOL_AUTHORIZATION`
 * gate target and stays available on read-only stations; its own service
 * self-gates and the gate's catch-403 surfaces a denial. `costHint:"free"` —
 * access and view admin is never metered. Its result is the standard mutation
 * result, shown as a change card (#1156; also `member_management` and
 * `tag_management`).
 */
const rbacWrite = (): ToolCapability => ({
  pure: false,
  reads: [],
  writes: [],
  consumption: { mode: "none" },
  computeShape: "mutate",
  costHint: "free",
  locks: [],
  resultKind: "mutation-result",
  production: { kind: "value" },
  alwaysAvailable: false,
});

const CAPABILITIES: Record<string, ToolCapability> = {
  // data_query
  // #1370: its description and refusals send the agent to function_lookup.
  sql_query: {
    ...engineRead("data-table", "scan"),
    companions: ["function_lookup"],
  },
  display_entity_records: engineRead("data-table", "scan"),
  // visualize (#269) — an engine read like the above, but each call makes a
  // dedicated claude-opus-4-8 codegen sub-call to synthesize the D3 program,
  // so it is application-metered `expensive` (not `free` like engineRead).
  visualize_d3: {
    pure: false,
    reads: ["entity_records"],
    writes: [],
    consumption: { mode: "engine-pushdown" },
    computeShape: "visualize",
    costHint: "expensive",
    locks: [],
    resultKind: "d3",
    production: { kind: "rows", onLarge: "handle" },
    alwaysAvailable: false,
  },
  // gis (#314) — like visualize_d3, an engine read that renders a widget, but
  // the agent authors the MapSpec directly (no codegen sub-call), so it is
  // `free`, not `expensive`. `geo` render ⇒ production.kind "rows".
  visualize_map: {
    pure: false,
    reads: ["entity_records"],
    writes: [],
    consumption: { mode: "engine-pushdown" },
    computeShape: "visualize",
    costHint: "free",
    locks: [],
    resultKind: "geo",
    production: { kind: "rows", onLarge: "handle" },
    alwaysAvailable: false,
  },
  // geocode / reverse_geocode (#315): metered external-provider calls (Portal
  // pays Mapbox), no dataset consumption, a scalar value the agent routes into
  // a MapSpec. A cache hit is charged 0 via the registered cost resolver.
  geocode: {
    pure: false,
    reads: [],
    writes: [],
    consumption: { mode: "none" },
    computeShape: "map",
    costHint: "metered",
    locks: [],
    resultKind: "scalar",
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  reverse_geocode: {
    pure: false,
    reads: [],
    writes: [],
    consumption: { mode: "none" },
    computeShape: "map",
    costHint: "metered",
    locks: [],
    resultKind: "scalar",
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  // bulk_geocode_records (#315): an async, expensive job that writes GeoJSON
  // Points into a geometry column. `resultKind: "progress"` ⇒ the wrap defers
  // the charge to the processor (bill-on-success); it locks its target entity.
  bulk_geocode_records: {
    pure: false,
    reads: ["entity_records"],
    writes: ["entity_records"],
    consumption: { mode: "streaming" },
    computeShape: "map",
    costHint: "expensive",
    locks: ["targetConnectorEntityIds"],
    resultKind: "progress",
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  // resolve_identity returns a structured match set the agent consumes; not
  // auto-surfaced (scalar = no inline display block — preserves prior behavior).
  resolve_identity: engineRead("scalar", "scan"),
  // statistics — describe_column / correlate / detect_outliers / aggregate
  // removed in #130 E2 (expressed directly in sql_query).
  //
  // cluster: exact in-memory for small N; mini-batch k-means folds a large
  // handle online (#153). streaming, still cost-gated.
  cluster: streamingReduce("scalar", "expensive"),
  // hypothesis_test is engine-pushdown (#130 E2c): the t-tests push their
  // O(N) reduction (avg / var_samp / count) into SQL over the source handle;
  // the O(1) statistic + p-value run in-tool. mann_whitney (rank-over-union)
  // and chi_squared (array input) stay on the in-memory path.
  hypothesis_test: enginePushdownReduce("scalar"),
  // regression — trend / changepoint / decompose removed in #130 E2
  // (expressed directly in sql_query). regression itself is engine-pushdown
  // (#130 E2c): X'X / X'y / y'y accumulate as SQL sums over the source
  // handle, the k×k solve + SE/t/p/CI run in-tool (per-row residuals omitted
  // on the pushdown path). Inline rows keep the full in-memory result.
  regression: enginePushdownReduce("scalar"),
  // logistic_regression: exact IRLS for small N; AdaGrad SGD folds a large
  // handle online (#153). streaming, still cost-gated.
  logistic_regression: streamingReduce("scalar", "expensive"),
  // forecast folds online over the cursor (#129) — streaming, not bounded.
  forecast: streamingReduce("scalar"),
  // financial — pure math
  tvm: pureMath(),
  npv: pureMath(),
  irr: pureMath(),
  xnpv: pureMath(),
  xirr: pureMath(),
  depreciation: pureMath("scalar"),
  amortize: pureMath("scalar"),
  bond_math: pureMath(),
  // financial — compute over a dataset. sharpe_ratio / max_drawdown /
  // rolling_returns removed in #130 E2 (expressed directly in sql_query).
  //
  // var_cvar is engine-pushdown (#130 E2c): the O(N) reduction
  // (percentile_cont / avg / stddev) runs in SQL over the source handle;
  // the O(1) quantile/tail residue runs in-tool. Exact at any N. Falls back
  // to in-memory bounded for inline rows / non-re-executable handles.
  var_cvar: enginePushdownReduce("scalar"),
  // portfolio_metrics folds online over the cursor (#152) — a true reduce
  // (returns series → one scalar summary), streaming past 100k.
  portfolio_metrics: streamingReduce("scalar"),
  // technical_indicator is a per-row MAP (N rows → N aligned indicator
  // values) emitting a {dates, values} series, so resultKind is data-table.
  // It STREAMS (#159): a small input returns the series inline; a large
  // query handle is folded in one ordered pass into a cursor-backed
  // transform handle, so it scales to any N (no onOverflow wall).
  technical_indicator: {
    pure: true,
    reads: [],
    writes: [],
    consumption: { mode: "streaming" },
    computeShape: "map",
    costHint: "free",
    locks: [],
    resultKind: "data-table",
    // Per-row series: inline small, transform handle past the threshold (#159).
    production: { kind: "rows", onLarge: "handle" },
    alwaysAvailable: false,
  },
  // help (#1050; #367) — answers general questions from shipped content and
  // never reads the station or org data, so pure. Free, so the cost gate
  // never charges or denies it.
  platform_help: {
    pure: true,
    reads: [],
    writes: [],
    consumption: { mode: "none" },
    computeShape: "scan",
    costHint: "free",
    locks: [],
    // #1049: its result renders as a help block quoting the entries verbatim.
    resultKind: "help",
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  // web_search — external read, no record input
  web_search: {
    pure: false,
    reads: [],
    writes: [],
    consumption: { mode: "none" },
    computeShape: "scan",
    costHint: "metered",
    locks: [],
    // not auto-surfaced as a table today (preserves prior behavior).
    resultKind: "scalar",
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  // entity_management — synchronous writes
  entity_record_create: entityWrite(["entity_records"], ["connectorEntityId"]),
  entity_record_update: entityWrite(["entity_records"], ["recordIds"]),
  entity_record_delete: entityWrite(["entity_records"], ["recordIds"]),
  connector_entity_create: entityWrite(
    ["connector_entities"],
    ["connectorInstanceId"]
  ),
  connector_entity_update: entityWrite(
    ["connector_entities"],
    ["connectorInstanceId"]
  ),
  connector_entity_delete: entityWrite(
    ["connector_entities"],
    ["connectorInstanceId"]
  ),
  field_mapping_create: entityWrite(["field_mappings"], ["connectorEntityId"]),
  field_mapping_update: entityWrite(["field_mappings"], ["connectorEntityId"]),
  field_mapping_delete: entityWrite(["field_mappings"], ["connectorEntityId"]),
  // entity_management — async bulk write job (per-record map dispatch)
  transform_entity_records: {
    pure: false,
    reads: ["entity_records"],
    writes: ["entity_records"],
    consumption: { mode: "streaming" },
    computeShape: "map",
    costHint: "expensive",
    locks: ["targetConnectorEntityIds"],
    resultKind: "progress",
    // The job's terminal result is a progress/summary value, not inline rows.
    production: { kind: "value" },
    alwaysAvailable: false,
  },
  // rbac_management (#629) — control-plane reads + mutations, service-self-gated.
  policy_list: rbacRead(),
  policy_create: rbacWrite(),
  policy_update: rbacWrite(),
  policy_delete: rbacWrite(),
  role_list: rbacRead(),
  role_create: rbacWrite(),
  role_update: rbacWrite(),
  role_delete: rbacWrite(),
  group_list: rbacRead(),
  group_create: rbacWrite(),
  group_update: rbacWrite(),
  group_delete: rbacWrite(),
  group_set_members: rbacWrite(),
  member_list: rbacRead(),
  share_grantee_search: rbacRead(),
  member_set_roles: rbacWrite(),
  member_set_groups: rbacWrite(),
  grant_share: rbacWrite(),
  grant_revoke: rbacWrite(),
  grant_list: rbacRead(),
  // member_management (#847) — roster admin over SeatService, like RBAC.
  // Invitations render as `invitation` blocks (never with their link).
  member_invite: { ...rbacWrite(), resultKind: "invitation" },
  invitation_list: rbacRead(),
  invitation_show: { ...rbacRead(), resultKind: "invitation" },
  invitation_revoke: rbacWrite(),
  member_remove: rbacWrite(),
  seat_usage: rbacRead(),
  // #1304: starts a bulk_action job through BulkActionService, which checks
  // the action's own permission and takes the job lock itself (records lock
  // their entity through enqueueExclusive; a refusal is the typed 409). So,
  // like the member tools, `writes:[]`: no TOOL_AUTHORIZATION gate (member
  // actions have no entity to gate on), and free.
  bulk_action_start: { ...rbacWrite(), resultKind: "progress" },
  // view_management (#645) — control-plane over curated views, like RBAC.
  curated_view_list: rbacRead(),
  curated_view_entity_list: rbacRead(),
  curated_view_get: rbacRead(),
  curated_view_create: rbacWrite(),
  curated_view_update: rbacWrite(),
  curated_view_delete: rbacWrite(),
  curated_view_share: rbacWrite(),
  // #1036: station attachment of views — control-plane, self-gated by
  // StationAttachmentService (station write + view read).
  curated_view_attach: rbacWrite(),
  curated_view_detach: rbacWrite(),
  station_list: rbacRead(),
  // tag_management (#1071) — control-plane over tags, self-gated by
  // EntityTagService / TagAssignmentService with the routes' own checks.
  tag_list: rbacRead(),
  // Smoke walk: the pack's own way to find object ids.
  tag_target_list: rbacRead(),
  tag_create: rbacWrite(),
  tag_update: rbacWrite(),
  tag_delete: rbacWrite(),
  tag_assign: rbacWrite(),
  tag_unassign: rbacWrite(),
};

/**
 * Per-tool authorization descriptors for the per-caller tool-authorization gate
 * (#629). One entry per data-plane **write** tool; the gate reads it to check
 * each write per object (create → the owned create rule; batch → every
 * bounded item). #829: records and field mappings are parts of their entity,
 * so their tools are `parts` descriptors that need write on each owning
 * entity (named by `objectPaths`, or read off the stored part rows). An
 * entity's create names its connector in `containerPaths`, and its delete
 * also needs write on the stored connector. Tools absent here are
 * not data-plane writes the gate pre-flights — read/pure tools, and the
 * `rbac_management` tools (authorized by their own service, surfaced by the
 * gate's catch-403). A guard test asserts every `writes[]` tool is covered.
 */
export const TOOL_AUTHORIZATION: Record<string, ToolAuthorization> = {
  entity_record_create: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    objectPaths: ["items[].connectorEntityId"],
    lock: { target: "record", itemsArg: "items", idField: "connectorEntityId" },
  },
  entity_record_update: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    partType: "entity_record",
    itemsArg: "items",
    idField: "entityRecordId",
    lock: { target: "record", itemsArg: "items", idField: "connectorEntityId" },
  },
  entity_record_delete: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    partType: "entity_record",
    itemsArg: "items",
    idField: "entityRecordId",
    lock: { target: "record", itemsArg: "items", idField: "connectorEntityId" },
  },
  connector_entity_create: {
    verb: "write",
    resourceType: "entity",
    mode: "create",
    containerPaths: ["items[].connectorInstanceId"],
    lock: {
      target: "connectorInstance",
      itemsArg: "items",
      idField: "connectorInstanceId",
    },
  },
  connector_entity_update: {
    verb: "write",
    resourceType: "entity",
    mode: "batch",
    itemsArg: "items",
    idField: "connectorEntityId",
    lock: {
      target: "connectorEntity",
      itemsArg: "items",
      idField: "connectorEntityId",
    },
  },
  connector_entity_delete: {
    verb: "delete",
    resourceType: "entity",
    mode: "batch",
    itemsArg: "items",
    idField: "connectorEntityId",
    lock: {
      target: "connectorEntity",
      itemsArg: "items",
      idField: "connectorEntityId",
    },
  },
  field_mapping_create: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    objectPaths: ["items[].connectorEntityId"],
    // #832: each item's column definition is a reference; it needs read.
    references: [
      {
        resourceType: "column_definition",
        paths: ["items[].columnDefinitionId"],
      },
    ],
    lock: {
      target: "fieldMapping",
      itemsArg: "items",
      idField: "connectorEntityId",
    },
  },
  field_mapping_update: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    partType: "field_mapping",
    itemsArg: "items",
    idField: "fieldMappingId",
    lock: {
      target: "fieldMapping",
      itemsArg: "items",
      idField: "fieldMappingId",
      resolve: "fieldMappingEntity",
    },
  },
  field_mapping_delete: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    partType: "field_mapping",
    // It also clears each mapping's counterpart on another entity.
    counterparts: true,
    itemsArg: "items",
    idField: "fieldMappingId",
    lock: {
      target: "fieldMapping",
      itemsArg: "items",
      idField: "fieldMappingId",
      resolve: "fieldMappingEntity",
    },
  },
  // Whole-entity scans. #829: they write the entity's records, so they need
  // write on every target entity, and read on a transform's source.
  bulk_geocode_records: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    objectPaths: ["connectorEntityId"],
    lock: { enqueues: "bulk_geocode", entityIdArgs: ["connectorEntityId"] },
  },
  transform_entity_records: {
    verb: "write",
    resourceType: "entity",
    mode: "parts",
    objectPaths: ["expression.writes[].targetConnectorEntityId"],
    readPaths: ["sourceConnectorEntityId"],
    lock: {
      enqueues: "bulk_transform",
      entityIdArgs: [
        "sourceConnectorEntityId",
        "expression.writes[].targetConnectorEntityId",
      ],
    },
  },
};

/** #645: each source spec's attached tool, so a spec listed in several packs
 *  (`member_list`) comes out as the same object in every one of them. */
const ATTACHED_TOOLS = new Map<
  ToolpackToolSpec,
  BuiltinToolpack["tools"][number]
>();

/** Attach each tool's declared capability from the matrix; throw on any
 *  tool that lacks one (the completeness guarantee). */
function attachCapabilities(spec: BuiltinToolpackSpec): BuiltinToolpack {
  return {
    ...spec,
    tools: spec.tools.map((tool) => {
      const attached = ATTACHED_TOOLS.get(tool);
      if (attached) return attached;
      const capability = CAPABILITIES[tool.name];
      if (!capability) {
        throw new Error(
          `builtin-toolpacks: no capability declared for tool '${tool.name}'`
        );
      }
      const result = { ...tool, capability };
      ATTACHED_TOOLS.set(tool, result);
      return result;
    }),
  };
}

// ── Public registry ──────────────────────────────────────────────────

export const BUILTIN_TOOLPACKS: ReadonlyArray<BuiltinToolpack> = Object.freeze(
  [
    DATA_QUERY_PACK,
    VISUALIZE_PACK,
    STATISTICS_PACK,
    REGRESSION_PACK,
    FINANCIAL_PACK,
    WEB_SEARCH_PACK,
    ENTITY_MANAGEMENT_PACK,
    RBAC_MANAGEMENT_PACK,
    VIEW_MANAGEMENT_PACK,
    GIS_PACK,
    HELP_PACK,
    MEMBER_MANAGEMENT_PACK,
    TAG_MANAGEMENT_PACK,
  ].map(attachCapabilities)
);

export const BUILTIN_TOOLPACK_BY_SLUG: Record<
  BuiltinToolpackSlug,
  BuiltinToolpack
> = Object.freeze(
  Object.fromEntries(BUILTIN_TOOLPACKS.map((p) => [p.slug, p])) as Record<
    BuiltinToolpackSlug,
    BuiltinToolpack
  >
);

export function isBuiltinToolpackSlug(s: string): s is BuiltinToolpackSlug {
  return Object.prototype.hasOwnProperty.call(BUILTIN_TOOLPACK_BY_SLUG, s);
}
