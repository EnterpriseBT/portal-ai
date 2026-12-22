-- #1370: the platform function library, part 3: aggregates and schedules.
--
-- The range forms of the financial functions are ordered aggregates over
-- rows, IRR(amount ORDER BY period), next to 0163's array forms, and they
-- give the same answer over the same flows: each final function calls the
-- array form's solver. MEDIAN, PERCENTILE, STDEV, VAR (sample statistics)
-- and EMA (used OVER (ORDER BY ...) for a running value) complete the
-- family. AMORTIZATION_SCHEDULE and DEPRECIATION_SCHEDULE are table
-- functions, read in FROM.
--
-- Aggregates compute in double precision (any number casts implicitly) and
-- return numeric. A NULL value is skipped where the array form skips it
-- (NPV, IRR, the statistics, EMA); XNPV and XIRR pair values with dates, so
-- a blank in either makes the result NULL, as in the array form. Helpers
-- start with an underscore and aren't callable through the SQL gate. The
-- schema grants USAGE to PUBLIC (0162). Idempotent (CREATE OR REPLACE, PG14+).;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._npv_state(state double precision[], rate double precision, cash_flow double precision)
RETURNS double precision[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
BEGIN
  IF cash_flow IS NULL THEN RETURN state; END IF;
  IF state IS NULL THEN state := ARRAY[rate, 0, 0]; END IF;
  RETURN ARRAY[state[1], state[2] + 1,
               state[3] + cash_flow / power(1 + state[1], state[2] + 1)];
EXCEPTION WHEN numeric_value_out_of_range OR division_by_zero THEN
  RETURN ARRAY[state[1], state[2] + 1, 'NaN'];
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._npv_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN state IS NULL OR state[1] = -1 OR state[1] IS NULL OR state[3] = 'NaN' THEN NULL ELSE state[3]::numeric END $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.npv(double precision, double precision) (
  SFUNC = platform._npv_state,
  STYPE = double precision[],
  FINALFUNC = platform._npv_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._irr_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.irr(state) $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.irr(double precision) (
  SFUNC = pg_catalog.array_append,
  STYPE = double precision[],
  INITCOND = '{}',
  FINALFUNC = platform._irr_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._dated_flows_state(state double precision[], rate double precision, cash_flow double precision, day date)
RETURNS double precision[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ 
SELECT CASE
  WHEN state IS NULL THEN ARRAY[rate, (cash_flow IS NULL OR day IS NULL)::int,
                                cash_flow, (day - DATE '2000-01-01')]::double precision[]
  WHEN cash_flow IS NULL OR day IS NULL THEN state[1:1] || ARRAY[1]::double precision[] || state[3:]
  ELSE state || ARRAY[cash_flow, (day - DATE '2000-01-01')]::double precision[]
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._dated_flows(state double precision[], OUT rate double precision, OUT flows double precision[], OUT dates date[])
RETURNS record LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  n int := (cardinality(state) - 2) / 2;
BEGIN
  rate := state[1];
  flows := '{}';
  dates := '{}';
  FOR i IN 1 .. n LOOP
    flows := flows || state[1 + 2 * i];
    dates := dates || (DATE '2000-01-01' + state[2 + 2 * i]::int);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._xnpv_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN state IS NULL OR state[2] = 1 THEN NULL ELSE (SELECT platform.xnpv(f.rate, f.flows, f.dates) FROM platform._dated_flows(state) f) END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._xirr_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN state IS NULL OR state[2] = 1 THEN NULL ELSE (SELECT platform.xirr(f.flows, f.dates) FROM platform._dated_flows(state) f) END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._xirr_state(state double precision[], cash_flow double precision, day date)
RETURNS double precision[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform._dated_flows_state(state, 0.1, cash_flow, day) $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.xnpv(double precision, double precision, date) (
  SFUNC = platform._dated_flows_state,
  STYPE = double precision[],
  FINALFUNC = platform._xnpv_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.xirr(double precision, date) (
  SFUNC = platform._xirr_state,
  STYPE = double precision[],
  FINALFUNC = platform._xirr_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._percentile_of(sorted double precision[], fraction double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ 
SELECT CASE
  WHEN cardinality(sorted) = 0 OR fraction IS NULL OR fraction < 0 OR fraction > 1 THEN NULL
  ELSE (sorted[1 + floor((cardinality(sorted) - 1) * fraction)::int]
        + ((cardinality(sorted) - 1) * fraction - floor((cardinality(sorted) - 1) * fraction))
        * (sorted[1 + ceil((cardinality(sorted) - 1) * fraction)::int]
           - sorted[1 + floor((cardinality(sorted) - 1) * fraction)::int]))::numeric
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._sorted(vals double precision[])
RETURNS double precision[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT coalesce(array_agg(v ORDER BY v), '{}') FROM unnest(vals) AS v WHERE v IS NOT NULL $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._median_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform._percentile_of(platform._sorted(state), 0.5) $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.median(double precision) (
  SFUNC = pg_catalog.array_append,
  STYPE = double precision[],
  INITCOND = '{}',
  FINALFUNC = platform._median_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._percentile_state(state double precision[], value double precision, fraction double precision)
RETURNS double precision[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ 
SELECT CASE
  WHEN state IS NULL THEN ARRAY[fraction]::double precision[] || CASE WHEN value IS NULL THEN '{}'::double precision[] ELSE ARRAY[value] END
  WHEN value IS NULL THEN state
  ELSE state || value
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._percentile_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN state IS NULL THEN NULL ELSE platform._percentile_of(platform._sorted(state[2:]), state[1]) END $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.percentile(double precision, double precision) (
  SFUNC = platform._percentile_state,
  STYPE = double precision[],
  FINALFUNC = platform._percentile_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._stdev_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.float8_stddev_samp(state)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._var_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.float8_var_samp(state)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.stdev(double precision) (
  SFUNC = pg_catalog.float8_accum,
  STYPE = double precision[],
  INITCOND = '{0,0,0}',
  FINALFUNC = platform._stdev_final,
  COMBINEFUNC = pg_catalog.float8_combine,
  PARALLEL = SAFE
);
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.var(double precision) (
  SFUNC = pg_catalog.float8_accum,
  STYPE = double precision[],
  INITCOND = '{0,0,0}',
  FINALFUNC = platform._var_final,
  COMBINEFUNC = pg_catalog.float8_combine,
  PARALLEL = SAFE
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._ema_state(state double precision, value double precision, alpha double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ 
SELECT CASE
  WHEN alpha IS NULL OR alpha <= 0 OR alpha > 1 THEN 'NaN'::double precision
  WHEN value IS NULL THEN state
  WHEN state IS NULL THEN value
  ELSE alpha * value + (1 - alpha) * state
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._ema_final(state double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT nullif(state, 'NaN')::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE AGGREGATE platform.ema(double precision, double precision) (
  SFUNC = platform._ema_state,
  STYPE = double precision,
  FINALFUNC = platform._ema_final,
  PARALLEL = RESTRICTED
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.amortization_schedule(amount double precision, annual_rate double precision, periods double precision, periods_per_year double precision DEFAULT 12)
RETURNS TABLE(period int, payment numeric, interest numeric, principal numeric, balance numeric) LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  bal numeric := amount::numeric;
  r numeric := annual_rate::numeric / periods_per_year::numeric;
  n int := periods::int;
  pay numeric;
  int_part numeric;
  prin_part numeric;
BEGIN
  IF amount IS NULL OR amount <= 0 OR periods IS NULL OR periods <= 0 OR periods <> trunc(periods)
     OR annual_rate IS NULL OR annual_rate < 0 OR periods_per_year IS NULL OR periods_per_year <= 0 THEN
    RETURN;
  END IF;
  pay := CASE WHEN r = 0 THEN bal / n ELSE bal * r / (1 - power(1 + r, -n)) END;
  FOR p IN 1 .. n LOOP
    int_part := bal * r;
    prin_part := CASE WHEN p = n THEN bal ELSE pay - int_part END;
    bal := bal - prin_part;
    period := p;
    payment := int_part + prin_part;
    interest := int_part;
    principal := prin_part;
    balance := bal;
    RETURN NEXT;
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.depreciation_schedule(cost double precision, salvage double precision, life double precision, method text DEFAULT 'sln')
RETURNS TABLE(period int, depreciation numeric, accumulated numeric, book_value numeric) LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  m text := lower(method);
  acc numeric := 0;
  dep numeric;
BEGIN
  IF m IS NULL OR m NOT IN ('sln', 'db', 'ddb') OR life IS NULL OR life <= 0 OR life <> trunc(life)
     OR cost IS NULL OR salvage IS NULL THEN
    RETURN;
  END IF;
  FOR p IN 1 .. life::int LOOP
    dep := CASE m WHEN 'sln' THEN platform.sln(cost, salvage, life)
                  WHEN 'db' THEN platform.db(cost, salvage, life, p)
                  ELSE platform.ddb(cost, salvage, life, p) END;
    IF dep IS NULL THEN RETURN; END IF;
    acc := acc + dep;
    period := p;
    depreciation := dep;
    accumulated := acc;
    book_value := cost::numeric - acc;
    RETURN NEXT;
  END LOOP;
END
$$;
