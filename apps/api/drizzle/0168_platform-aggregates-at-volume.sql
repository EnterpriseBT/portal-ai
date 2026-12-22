-- #1370 slice 11: the function library at volume. Measured with
-- `npm run bench:platform-aggregates` (numbers in the spec's performance
-- section); every change keeps each function's results.
--
-- 1. PERCENTILE, XNPV and XIRR lose their aggregate forms. A multi-argument
--    aggregate's state can't grow in place (only the built-in one-argument
--    array_append does), so they copied their state on every row: a 100k-row
--    group passed the statement timeout. Their array forms take
--    `array_agg(...)`, which grows linearly; PERCENTILE gains one.
-- 2. MEDIAN and PERCENTILE sort with percentile_cont, and MEDIAN over many
--    groups sorts rather than spilling hashed array states.
-- 3. The NPV aggregate's state function drops its EXCEPTION block (a
--    subtransaction per row) for explicit guards. A flow so distant that its
--    discount factor overflows contributes nothing, as _pv_at already
--    treats one, rather than making the whole result NULL; the array form
--    does the same instead of raising.
-- 4. The rate solver behind IRR and XIRR evaluates the present value and its
--    slope in one pass, safeguards Newton once it has bracketed the root, and
--    builds its time arrays without a per-element copy.
-- 5. PERIOD_OF, PERIOD_START and PERIOD_END compute the built-in calendar
--    sets inline (the planner expands them into date arithmetic), and look a
--    stored set's current period up directly.

-- destructive-ok: the aggregate form is replaced by PERCENTILE(array_agg(x), fraction); its state copied per row (#1370)
DROP AGGREGATE IF EXISTS platform.percentile(double precision, double precision);
--> statement-breakpoint
-- destructive-ok: the aggregate form is replaced by XNPV(rate, array_agg(v), array_agg(d)) (#1370)
DROP AGGREGATE IF EXISTS platform.xnpv(double precision, double precision, date);
--> statement-breakpoint
-- destructive-ok: the aggregate form is replaced by XIRR(array_agg(v), array_agg(d)) (#1370)
DROP AGGREGATE IF EXISTS platform.xirr(double precision, date);
--> statement-breakpoint
-- destructive-ok: state and final functions of the dropped aggregates; nothing else calls them (#1370)
DROP FUNCTION IF EXISTS platform._percentile_state(double precision[], double precision, double precision);
--> statement-breakpoint
-- destructive-ok: final function of the dropped PERCENTILE aggregate (#1370)
DROP FUNCTION IF EXISTS platform._percentile_final(double precision[]);
--> statement-breakpoint
-- destructive-ok: final function of the dropped XNPV aggregate (#1370)
DROP FUNCTION IF EXISTS platform._xnpv_final(double precision[]);
--> statement-breakpoint
-- destructive-ok: final function of the dropped XIRR aggregate (#1370)
DROP FUNCTION IF EXISTS platform._xirr_final(double precision[]);
--> statement-breakpoint
-- destructive-ok: state function of the dropped XIRR aggregate (#1370)
DROP FUNCTION IF EXISTS platform._xirr_state(double precision[], double precision, date);
--> statement-breakpoint
-- destructive-ok: state function of the dropped XNPV/XIRR aggregates (#1370)
DROP FUNCTION IF EXISTS platform._dated_flows_state(double precision[], double precision, double precision, date);
--> statement-breakpoint
-- destructive-ok: state decoder of the dropped XNPV/XIRR aggregates (#1370)
DROP FUNCTION IF EXISTS platform._dated_flows(double precision[]);
--> statement-breakpoint
-- percentile_cont interpolates exactly as _percentile_of does, and sorts
-- in C rather than through array_agg(... ORDER BY).
CREATE OR REPLACE FUNCTION platform.percentile(vals double precision[], fraction double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
SELECT CASE WHEN fraction IS NULL OR fraction < 0 OR fraction > 1 THEN NULL
  ELSE (SELECT pg_catalog.percentile_cont(fraction) WITHIN GROUP (ORDER BY v) FROM unnest(vals) AS v)::numeric
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._median_final(state double precision[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.percentile(state, 0.5) $$;
--> statement-breakpoint
-- destructive-ok: helper superseded by percentile_cont; nothing calls it after _median_final above (#1370)
DROP FUNCTION IF EXISTS platform._percentile_of(double precision[], double precision);
--> statement-breakpoint
-- destructive-ok: helper superseded by percentile_cont; nothing calls it after _median_final above (#1370)
DROP FUNCTION IF EXISTS platform._sorted(double precision[]);
--> statement-breakpoint
-- SSPACE: a group's state is an array of its values, far larger than the
-- planner's default guess, so a GROUP BY over many groups sorts rather than
-- hashing states it would spill. No combine function: merging partial
-- arrays copies them, which measured slower than one process.
CREATE OR REPLACE AGGREGATE platform.median(double precision) (
  SFUNC = pg_catalog.array_append,
  STYPE = double precision[],
  INITCOND = '{}',
  FINALFUNC = platform._median_final,
  SSPACE = 100000,
  PARALLEL = SAFE
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._npv_state(state double precision[], rate double precision, cash_flow double precision)
RETURNS double precision[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  lg double precision;
  size double precision;
BEGIN
  IF cash_flow IS NULL THEN RETURN state; END IF;
  IF state IS NULL THEN state := ARRAY[rate, 0, 0]; END IF;
  IF state[1] IS NULL OR state[1] = -1 OR state[3] = 'NaN' THEN
    RETURN ARRAY[state[1], state[2] + 1, 'NaN'];
  END IF;
  -- The term's size in log space, so neither the factor nor the quotient
  -- can overflow: one past e^690 makes the NPV NaN (no answer), one below
  -- e^-700 (or a factor past e^700) is too small to count.
  IF cash_flow = 0 THEN RETURN ARRAY[state[1], state[2] + 1, state[3]]; END IF;
  lg := (state[2] + 1) * ln(abs(1 + state[1]));
  size := ln(abs(cash_flow)) - lg;
  IF size > 690 OR lg < -700 THEN RETURN ARRAY[state[1], state[2] + 1, 'NaN']; END IF;
  IF size < -700 OR lg > 700 THEN RETURN ARRAY[state[1], state[2] + 1, state[3]]; END IF;
  RETURN ARRAY[state[1], state[2] + 1, state[3] + cash_flow / power(1 + state[1], state[2] + 1)];
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.npv(rate double precision, cash_flows double precision[])
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total double precision := 0;
  i int := 0;
  v double precision;
  lg double precision;
  size double precision;
BEGIN
  IF rate = -1 THEN RETURN NULL; END IF;
  FOREACH v IN ARRAY coalesce(cash_flows, '{}') LOOP
    CONTINUE WHEN v IS NULL;
    i := i + 1;
    CONTINUE WHEN total = 'NaN' OR v = 0;
    -- As the aggregate's state function bounds each term.
    lg := i * ln(abs(1 + rate));
    size := ln(abs(v)) - lg;
    IF size > 690 OR lg < -700 THEN total := 'NaN'; CONTINUE; END IF;
    CONTINUE WHEN size < -700 OR lg > 700;
    total := total + v / power(1 + rate, i);
  END LOOP;
  IF i = 0 OR total = 'NaN' THEN RETURN NULL; END IF;
  RETURN total::numeric;
END
$$;
--> statement-breakpoint
-- The present value at rate r and its slope, in one pass: NaN when a
-- discount factor overflows.
-- {pv, slope}: an array, so the solver assigns it as a simple expression
-- rather than running a query per step.
CREATE OR REPLACE FUNCTION platform._pv_and_slope(v double precision[], t double precision[], r double precision)
RETURNS double precision[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  lr double precision;
  e double precision;
  x double precision;
  pv double precision := 0;
  slope double precision := 0;
BEGIN
  IF v IS NULL OR t IS NULL THEN RETURN NULL; END IF;
  IF r <= -1 THEN RETURN ARRAY['NaN', 'NaN']::double precision[]; END IF;
  lr := ln(1 + r);
  -- The same bounds as _pv_at and the slope it replaces: a term past -700
  -- is too small to count, one past 700 makes the value NaN.
  FOR i IN 1 .. cardinality(v) LOOP
    CONTINUE WHEN v[i] = 0;
    e := -t[i] * lr;
    -- A term that would pass e^690 overflows a double: NaN. Only a growing
    -- factor (a negative rate) can get there, so the log is taken only then.
    IF e > 700 OR (t[i] <> 0 AND e - lr > 700)
       OR (e > 0 AND e + ln(abs(v[i])) > 690)
       OR (t[i] <> 0 AND e - lr > 0 AND e - lr + ln(abs(v[i]) * t[i]) > 690) THEN
      RETURN ARRAY['NaN', 'NaN']::double precision[];
    END IF;
    IF e >= -700 THEN
      x := v[i] * exp(e);
      pv := pv + x;
      IF t[i] <> 0 AND e - lr >= -700 THEN slope := slope - t[i] * x / (1 + r); END IF;
    ELSIF t[i] <> 0 AND e - lr >= -700 THEN
      slope := slope - t[i] * v[i] * exp(e - lr);
    END IF;
  END LOOP;
  RETURN ARRAY[pv, slope];
END
$$;
--> statement-breakpoint
-- The present value alone (the solver's grid and bisection, and XNPV), with
-- the same bounds; NULL for no flows, which XNPV over no rows passes.
CREATE OR REPLACE FUNCTION platform._pv_at(v double precision[], t double precision[], r double precision)
RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total double precision := 0;
  lr double precision;
  e double precision;
BEGIN
  IF v IS NULL OR t IS NULL THEN RETURN NULL; END IF;
  IF r <= -1 THEN RETURN 'NaN'; END IF;
  lr := ln(1 + r);
  FOR i IN 1 .. cardinality(v) LOOP
    e := -t[i] * lr;
    CONTINUE WHEN e < -700 OR v[i] = 0;
    IF e > 700 OR (e > 0 AND e + ln(abs(v[i])) > 690) THEN RETURN 'NaN'; END IF;
    total := total + v[i] * exp(e);
  END LOOP;
  RETURN total;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._cash_flow_rate(v double precision[], t double precision[], guess double precision)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  r double precision := guess;
  nr double precision;
  f double precision;
  df double precision;
  lo double precision;
  hi double precision;
  flo double precision;
  fhi double precision;
  mid double precision;
  fmid double precision;
  ps double precision[];
  pr double precision;
  pf double precision;
  step double precision;
  last double precision;
  changes integer := 0;
  inflow double precision := 0;
  outflow double precision := 0;
  in_t double precision := 0;
  out_t double precision := 0;
  grid double precision[] := ARRAY[-0.99, -0.9, -0.5, -0.2, -0.1, -0.01, 0, 0.01,
                                   0.1, 0.2, 0.5, 1, 10, 100, 1000];
BEGIN
  IF v IS NULL OR t IS NULL OR cardinality(v) < 2
     OR NOT (0 < ANY (v) AND 0 > ANY (v)) OR guess <= -1 THEN
    RETURN NULL;
  END IF;
  -- Flows that change sign once have exactly one rate (Descartes), so where
  -- the search starts changes only how long it takes: start from the rate
  -- that equates the inflows and outflows at their average times. Any other
  -- flows start from the guess, as a spreadsheet does.
  FOR i IN 1 .. cardinality(v) LOOP
    CONTINUE WHEN v[i] = 0 OR v[i] IS NULL;
    IF pf IS NOT NULL AND sign(v[i]) <> sign(pf) THEN changes := changes + 1; END IF;
    pf := v[i];
    IF v[i] > 0 THEN inflow := inflow + v[i]; in_t := in_t + v[i] * t[i];
    ELSE outflow := outflow - v[i]; out_t := out_t - v[i] * t[i]; END IF;
  END LOOP;
  pf := NULL;
  IF changes = 1 AND in_t / inflow <> out_t / outflow THEN
    -- ln(1 + r), so flows days apart (an exponent in the hundreds) can't
    -- overflow; used only when the rate is from -99% to 1000%.
    nr := ln(inflow / outflow) / (in_t / inflow - out_t / outflow);
    IF nr > ln(0.01) AND nr < ln(11) THEN r := exp(nr) - 1; END IF;
  END IF;
  -- Newton from there. Once two iterates straddle the root it is
  -- safeguarded (rtsafe): a step that would leave that bracket, or fails to
  -- halve the last one, bisects instead, so a far overshoot (where each step
  -- moves about (1 + r) / n) can't crawl for the whole budget.
  FOR i IN 1 .. 100 LOOP
    ps := platform._pv_and_slope(v, t, r);
    f := ps[1];
    df := ps[2];
    EXIT WHEN f = 'NaN' OR df = 'NaN';
    IF f = 0 THEN RETURN round(r::numeric, 12); END IF;
    IF lo IS NULL AND pf IS NOT NULL AND sign(f) <> sign(pf) THEN
      lo := least(r, pr);
      hi := greatest(r, pr);
      flo := CASE WHEN r < pr THEN f ELSE pf END;
      step := hi - lo;
      last := step;
    ELSIF lo IS NOT NULL THEN
      IF sign(f) = sign(flo) THEN lo := r; flo := f; ELSE hi := r; END IF;
    END IF;
    IF lo IS NOT NULL AND (
         df = 0
         OR NOT (r - f / df > lo AND r - f / df < hi)
         OR abs(2 * f) > abs(last * df)) THEN
      last := step;
      nr := (lo + hi) / 2;
      step := abs(nr - r);
    ELSE
      EXIT WHEN df = 0;
      nr := r - f / df;
      IF lo IS NOT NULL THEN last := step; step := abs(nr - r); END IF;
    END IF;
    EXIT WHEN nr <= -1 OR nr = 'NaN' OR nr IN ('Infinity', '-Infinity');
    IF abs(nr - r) < 1e-10 THEN RETURN round(nr::numeric, 12); END IF;
    pr := r;
    pf := f;
    r := nr;
  END LOOP;
  lo := NULL;
  flo := NULL;
  FOREACH hi IN ARRAY grid LOOP
    fhi := platform._pv_at(v, t, hi);
    CONTINUE WHEN fhi = 'NaN';
    IF fhi = 0 THEN RETURN round(hi::numeric, 12); END IF;
    EXIT WHEN flo IS NOT NULL AND sign(flo) <> sign(fhi);
    lo := hi;
    flo := fhi;
  END LOOP;
  IF flo IS NULL OR fhi = 'NaN' OR sign(flo) = sign(fhi) THEN RETURN NULL; END IF;
  FOR i IN 1 .. 100 LOOP
    mid := (lo + hi) / 2;
    fmid := platform._pv_at(v, t, mid);
    IF fmid = 0 OR hi - lo < 1e-10 THEN RETURN round(mid::numeric, 12); END IF;
    IF fmid = 'NaN' OR sign(fmid) = sign(flo) THEN lo := mid; flo := fmid; ELSE hi := mid; END IF;
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- destructive-ok: superseded by _pv_and_slope; the solver above no longer calls it (#1370)
DROP FUNCTION IF EXISTS platform._pv_slope_at(double precision[], double precision[], double precision);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.irr(cash_flows double precision[], guess double precision DEFAULT 0.1)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
SELECT platform._cash_flow_rate(f.v, ARRAY(SELECT g::double precision FROM generate_series(0, coalesce(cardinality(f.v), 0) - 1) g), guess)
FROM (SELECT array_remove(cash_flows, NULL) AS v) f $$;
--> statement-breakpoint
-- Years from the first date: float8 division (numeric was most of its
-- cost), into an array filled in place rather than appended to.
CREATE OR REPLACE FUNCTION platform._flow_years(cash_flows double precision[], dates date[])
RETURNS double precision[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  n int := cardinality(cash_flows);
  t double precision[];
  first_day date;
BEGIN
  IF n IS NULL OR n = 0 OR n <> cardinality(dates)
     OR array_position(cash_flows, NULL) IS NOT NULL
     OR array_position(dates, NULL) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  first_day := dates[1];
  t := array_fill(0::double precision, ARRAY[n]);
  FOR i IN 1 .. n LOOP
    IF dates[i] < first_day THEN RETURN NULL; END IF;
    t[i] := (dates[i] - first_day) / 365::double precision;
  END LOOP;
  RETURN t;
END
$$;
--> statement-breakpoint
-- PERIOD_OF / PERIOD_START / PERIOD_END: a stored set's current period by a
-- direct lookup; anything else (an offset, `fiscal_year`, a missing key)
-- through platform._period, which raises for an unknown key.
CREATE OR REPLACE FUNCTION platform._period_name(d date, set_key text, n integer)
RETURNS text LANGUAGE plpgsql STABLE PARALLEL RESTRICTED
AS $$
DECLARE
  r text;
BEGIN
  IF n = 0 AND set_key <> 'fiscal_year' THEN
    SELECT v.name INTO r FROM pg_temp._period_set_periods v
    WHERE v.set_key = _period_name.set_key AND v.start_date <= d AND v.end_date >= d
    ORDER BY v.start_date DESC LIMIT 1;
    IF r IS NOT NULL THEN RETURN r; END IF;
  END IF;
  RETURN (SELECT p.name FROM platform._period(d, set_key, n) p);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._period_start(d date, set_key text, n integer)
RETURNS date LANGUAGE plpgsql STABLE PARALLEL RESTRICTED
AS $$
DECLARE
  r date;
BEGIN
  IF n = 0 AND set_key <> 'fiscal_year' THEN
    SELECT v.start_date INTO r FROM pg_temp._period_set_periods v
    WHERE v.set_key = _period_start.set_key AND v.start_date <= d AND v.end_date >= d
    ORDER BY v.start_date DESC LIMIT 1;
    IF r IS NOT NULL THEN RETURN r; END IF;
  END IF;
  RETURN (SELECT p.start_date FROM platform._period(d, set_key, n) p);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._period_end(d date, set_key text, n integer)
RETURNS date LANGUAGE plpgsql STABLE PARALLEL RESTRICTED
AS $$
DECLARE
  r date;
BEGIN
  IF n = 0 AND set_key <> 'fiscal_year' THEN
    SELECT v.end_date INTO r FROM pg_temp._period_set_periods v
    WHERE v.set_key = _period_end.set_key AND v.start_date <= d AND v.end_date >= d
    ORDER BY v.start_date DESC LIMIT 1;
    IF r IS NOT NULL THEN RETURN r; END IF;
  END IF;
  RETURN (SELECT p.end_date FROM platform._period(d, set_key, n) p);
END
$$;
--> statement-breakpoint
-- Single-expression SQL bodies, so the planner inlines them: a built-in
-- calendar set's current period is date arithmetic on the row.
CREATE OR REPLACE FUNCTION platform.period_of(d date, set_key text, n integer DEFAULT 0)
RETURNS text LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$
SELECT CASE
  WHEN d IS NULL OR set_key IS NULL OR n IS NULL THEN NULL
  WHEN n = 0 AND set_key IN ('calendar_year', 'calendar_quarter', 'calendar_month') THEN
    CASE
      WHEN d < DATE '1950-01-01' OR d > DATE '2149-12-31' THEN NULL
      WHEN set_key = 'calendar_year' THEN pg_catalog.to_char(d, 'YYYY')
      WHEN set_key = 'calendar_quarter' THEN pg_catalog.to_char(d, 'YYYY') || ' Q' || pg_catalog.to_char(d, 'Q')
      ELSE pg_catalog.to_char(d, 'Mon YYYY')
    END
  ELSE platform._period_name(d, set_key, n)
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_start(d date, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$
SELECT CASE
  WHEN d IS NULL OR set_key IS NULL OR n IS NULL THEN NULL
  WHEN n = 0 AND set_key IN ('calendar_year', 'calendar_quarter', 'calendar_month') THEN
    CASE
      WHEN d < DATE '1950-01-01' OR d > DATE '2149-12-31' THEN NULL
      ELSE pg_catalog.date_trunc(
             CASE set_key WHEN 'calendar_year' THEN 'year' WHEN 'calendar_quarter' THEN 'quarter' ELSE 'month' END,
             d::timestamp)::date
    END
  ELSE platform._period_start(d, set_key, n)
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_end(d date, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$
SELECT CASE
  WHEN d IS NULL OR set_key IS NULL OR n IS NULL THEN NULL
  WHEN n = 0 AND set_key IN ('calendar_year', 'calendar_quarter', 'calendar_month') THEN
    CASE
      WHEN d < DATE '1950-01-01' OR d > DATE '2149-12-31' THEN NULL
      ELSE (pg_catalog.date_trunc(
              CASE set_key WHEN 'calendar_year' THEN 'year' WHEN 'calendar_quarter' THEN 'quarter' ELSE 'month' END,
              d::timestamp)
            + pg_catalog.make_interval(months => CASE set_key WHEN 'calendar_year' THEN 12 WHEN 'calendar_quarter' THEN 3 ELSE 1 END)
            - INTERVAL '1 day')::date
    END
  ELSE platform._period_end(d, set_key, n)
END $$;
