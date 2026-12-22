-- #1370: the platform function library, part 2: financial closed forms,
-- depreciation, bond maths and the cash-flow solvers (array forms; the
-- ordered-aggregate forms are part 3).
--
-- Spreadsheet conventions throughout: cash paid out is negative (PMT of a
-- positive loan is negative), NPV discounts its first value one period, a
-- loan's `type` is 0 (end of period) or 1 (start). Arithmetic is double
-- precision (every numeric, integer or float argument casts implicitly) and
-- the result is numeric, like a number column.
--
-- A function with no answer returns NULL, never an error: a bad period, an
-- unknown frequency or basis, cash flows without a sign change, a solver that
-- doesn't converge. Each NULL is documented in core's FUNCTION_LIBRARY.
-- Helpers start with an underscore and aren't in the registry, so the SQL gate
-- refuses a call to one. The schema grants USAGE to PUBLIC (0162), so nothing
-- here needs a grant. Idempotent.;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.pmt(rate double precision, nper double precision, pv double precision, fv double precision DEFAULT 0, type double precision DEFAULT 0)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (CASE WHEN nper = 0 OR type NOT IN (0, 1) OR rate <= -1 THEN NULL WHEN rate = 0 THEN -(pv + fv) / nper ELSE -(rate * (fv + pv * power(1 + rate, nper))) / ((1 + rate * type) * (power(1 + rate, nper) - 1)) END)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.pv(rate double precision, nper double precision, pmt double precision, fv double precision DEFAULT 0, type double precision DEFAULT 0)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (CASE WHEN nper = 0 OR type NOT IN (0, 1) OR rate <= -1 THEN NULL WHEN rate = 0 THEN -(fv + pmt * nper) ELSE -(fv + pmt * (1 + rate * type) * (power(1 + rate, nper) - 1) / rate) / power(1 + rate, nper) END)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.fv(rate double precision, nper double precision, pmt double precision, pv double precision DEFAULT 0, type double precision DEFAULT 0)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (CASE WHEN nper = 0 OR type NOT IN (0, 1) OR rate <= -1 THEN NULL WHEN rate = 0 THEN -(pv + pmt * nper) ELSE -(pv * power(1 + rate, nper) + pmt * (1 + rate * type) * (power(1 + rate, nper) - 1) / rate) END)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ipmt(rate double precision, per double precision, nper double precision, pv double precision, fv double precision DEFAULT 0, type double precision DEFAULT 0)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  payment double precision;
  interest double precision;
BEGIN
  IF per < 1 OR per > nper OR per <> trunc(per) THEN RETURN NULL; END IF;
  payment := platform.pmt(rate, nper, pv, fv, type);
  IF payment IS NULL THEN RETURN NULL; END IF;
  IF per = 1 AND type = 1 THEN RETURN 0; END IF;
  IF rate = 0 THEN RETURN 0; END IF;
  -- The balance after per - 1 payments (FV over per - 1 periods), times rate.
  interest := -(pv * power(1 + rate, per - 1)
               + payment * (1 + rate * type) * (power(1 + rate, per - 1) - 1) / rate) * rate;
  IF type = 1 THEN interest := interest / (1 + rate); END IF;
  RETURN interest::numeric;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ppmt(rate double precision, per double precision, nper double precision, pv double precision, fv double precision DEFAULT 0, type double precision DEFAULT 0)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.pmt(rate, nper, pv, fv, type) - platform.ipmt(rate, per, nper, pv, fv, type) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.cumipmt(rate double precision, nper double precision, pv double precision, start_period double precision, end_period double precision, type double precision)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total numeric := 0;
BEGIN
  IF rate <= 0 OR nper <= 0 OR pv <= 0 OR type NOT IN (0, 1)
     OR start_period < 1 OR end_period < start_period OR end_period > nper
     OR start_period <> trunc(start_period) OR end_period <> trunc(end_period) THEN
    RETURN NULL;
  END IF;
  FOR p IN start_period::int .. end_period::int LOOP
    total := total + platform.ipmt(rate, p, nper, pv, 0, type);
  END LOOP;
  RETURN total;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.cumprinc(rate double precision, nper double precision, pv double precision, start_period double precision, end_period double precision, type double precision)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total numeric := 0;
BEGIN
  IF rate <= 0 OR nper <= 0 OR pv <= 0 OR type NOT IN (0, 1)
     OR start_period < 1 OR end_period < start_period OR end_period > nper
     OR start_period <> trunc(start_period) OR end_period <> trunc(end_period) THEN
    RETURN NULL;
  END IF;
  FOR p IN start_period::int .. end_period::int LOOP
    total := total + platform.ppmt(rate, p, nper, pv, 0, type);
  END LOOP;
  RETURN total;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.sln(cost double precision, salvage double precision, life double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (CASE WHEN life <= 0 THEN NULL ELSE (cost - salvage) / life END)::numeric $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.db(cost double precision, salvage double precision, life double precision, period double precision, months double precision DEFAULT 12)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  r double precision;
  total double precision;
  dep double precision;
BEGIN
  IF cost <= 0 OR salvage < 0 OR life <= 0 OR life <> trunc(life)
     OR months < 1 OR months > 12 OR months <> trunc(months)
     OR period < 1 OR period <> trunc(period)
     OR period > life + (CASE WHEN months < 12 THEN 1 ELSE 0 END) THEN
    RETURN NULL;
  END IF;
  r := round((1 - power(salvage / cost, 1 / life))::numeric, 3);
  dep := cost * r * months / 12;
  total := dep;
  FOR p IN 2 .. LEAST(period, life)::int LOOP
    dep := (cost - total) * r;
    total := total + dep;
  END LOOP;
  IF period = life + 1 THEN
    dep := (cost - total) * r * (12 - months) / 12;
  END IF;
  RETURN dep::numeric;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ddb(cost double precision, salvage double precision, life double precision, period double precision, factor double precision DEFAULT 2)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  acc double precision := 0;
  dep double precision := 0;
BEGIN
  IF cost < 0 OR salvage < 0 OR life <= 0 OR factor <= 0
     OR period < 1 OR period > life OR period <> trunc(period) THEN
    RETURN NULL;
  END IF;
  FOR p IN 1 .. period::int LOOP
    dep := GREATEST(LEAST((cost - acc) * factor / life, cost - salvage - acc), 0);
    acc := acc + dep;
  END LOOP;
  RETURN dep::numeric;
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
BEGIN
  IF rate = -1 THEN RETURN NULL; END IF;
  FOREACH v IN ARRAY coalesce(cash_flows, '{}') LOOP
    CONTINUE WHEN v IS NULL;
    i := i + 1;
    total := total + v / power(1 + rate, i);
  END LOOP;
  IF i = 0 THEN RETURN NULL; END IF;
  RETURN total::numeric;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._flow_years(cash_flows double precision[], dates date[])
RETURNS double precision[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  n int := cardinality(cash_flows);
  t double precision[] := '{}';
BEGIN
  IF n IS NULL OR n = 0 OR n <> cardinality(dates)
     OR array_position(cash_flows, NULL) IS NOT NULL
     OR array_position(dates, NULL) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  FOR i IN 1 .. n LOOP
    IF dates[i] < dates[1] THEN RETURN NULL; END IF;
    t := t || ((dates[i] - dates[1]) / 365.0)::double precision;
  END LOOP;
  RETURN t;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._pv_at(v double precision[], t double precision[], r double precision)
RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total double precision := 0;
  lr double precision;
  e double precision;
BEGIN
  IF r <= -1 THEN RETURN 'NaN'; END IF;
  lr := ln(1 + r);
  FOR i IN 1 .. cardinality(v) LOOP
    e := -t[i] * lr;
    CONTINUE WHEN e < -700 OR v[i] = 0;
    IF e > 700 THEN RETURN 'NaN'; END IF;
    total := total + v[i] * exp(e);
  END LOOP;
  RETURN total;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._pv_slope_at(v double precision[], t double precision[], r double precision)
RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  total double precision := 0;
  lr double precision;
  e double precision;
BEGIN
  IF r <= -1 THEN RETURN 'NaN'; END IF;
  lr := ln(1 + r);
  FOR i IN 1 .. cardinality(v) LOOP
    e := -(t[i] + 1) * lr;
    CONTINUE WHEN e < -700 OR v[i] = 0 OR t[i] = 0;
    IF e > 700 THEN RETURN 'NaN'; END IF;
    total := total - t[i] * v[i] * exp(e);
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
  grid double precision[] := ARRAY[-0.99, -0.9, -0.5, -0.2, -0.1, -0.01, 0, 0.01,
                                   0.1, 0.2, 0.5, 1, 10, 100, 1000];
BEGIN
  IF v IS NULL OR t IS NULL OR cardinality(v) < 2
     OR NOT (0 < ANY (v) AND 0 > ANY (v)) OR guess <= -1 THEN
    RETURN NULL;
  END IF;
  FOR i IN 1 .. 100 LOOP
    f := platform._pv_at(v, t, r);
    df := platform._pv_slope_at(v, t, r);
    EXIT WHEN f = 'NaN' OR df = 'NaN' OR df = 0;
    nr := r - f / df;
    EXIT WHEN nr <= -1 OR nr = 'NaN' OR nr IN ('Infinity', '-Infinity');
    IF abs(nr - r) < 1e-10 THEN RETURN round(nr::numeric, 12); END IF;
    r := nr;
  END LOOP;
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
CREATE OR REPLACE FUNCTION platform.xnpv(rate double precision, cash_flows double precision[], dates date[])
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN rate <= -1 THEN NULL ELSE nullif(platform._pv_at(cash_flows, platform._flow_years(cash_flows, dates), rate), 'NaN')::numeric END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.irr(cash_flows double precision[], guess double precision DEFAULT 0.1)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  v double precision[] := array_remove(cash_flows, NULL);
  t double precision[] := '{}';
BEGIN
  FOR i IN 0 .. coalesce(cardinality(v), 0) - 1 LOOP
    t := t || i::double precision;
  END LOOP;
  RETURN platform._cash_flow_rate(v, t, guess);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.xirr(cash_flows double precision[], dates date[], guess double precision DEFAULT 0.1)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform._cash_flow_rate(cash_flows, platform._flow_years(cash_flows, dates), guess) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._is_month_end(d date)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT d = (date_trunc('month', d) + interval '1 month' - interval '1 day')::date $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._coupon_date(maturity date, months_back int)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN platform._is_month_end(maturity) THEN (date_trunc('month', maturity - make_interval(months => months_back)) + interval '1 month' - interval '1 day')::date ELSE (maturity - make_interval(months => months_back))::date END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._coupon_count(settlement date, maturity date, frequency int)
RETURNS int LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  step int := 12 / frequency;
  k int := greatest(1, ((extract(year FROM age(maturity, settlement)) * 12
         + extract(month FROM age(maturity, settlement))) / step)::int);
BEGIN
  WHILE platform._coupon_date(maturity, (k - 1) * step) <= settlement LOOP
    k := k - 1;
  END LOOP;
  WHILE platform._coupon_date(maturity, k * step) > settlement LOOP
    k := k + 1;
  END LOOP;
  RETURN k;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._days_360(d1 date, d2 date, european boolean)
RETURNS int LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  a int := extract(day FROM d1);
  b int := extract(day FROM d2);
BEGIN
  IF european THEN
    IF a = 31 THEN a := 30; END IF;
    IF b = 31 THEN b := 30; END IF;
  ELSE
    IF extract(month FROM d1) = 2 AND platform._is_month_end(d1) THEN
      IF extract(month FROM d2) = 2 AND platform._is_month_end(d2) THEN b := 30; END IF;
      a := 30;
    END IF;
    IF b = 31 AND a >= 30 THEN b := 30; END IF;
    IF a = 31 THEN a := 30; END IF;
  END IF;
  RETURN (extract(year FROM d2) - extract(year FROM d1))::int * 360
       + (extract(month FROM d2) - extract(month FROM d1))::int * 30 + (b - a);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._coupon_period(settlement date, maturity date, frequency int, basis int, OUT e double precision, OUT a double precision, OUT dsc double precision, OUT n int)
RETURNS record LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  step int := 12 / frequency;
  pcd date;
  ncd date;
BEGIN
  n := platform._coupon_count(settlement, maturity, frequency);
  pcd := platform._coupon_date(maturity, n * step);
  ncd := platform._coupon_date(maturity, (n - 1) * step);
  e := CASE basis WHEN 1 THEN (ncd - pcd)::double precision
                  WHEN 3 THEN 365.0 / frequency
                  ELSE 360.0 / frequency END;
  a := CASE basis WHEN 0 THEN platform._days_360(pcd, settlement, false)
                  WHEN 4 THEN platform._days_360(pcd, settlement, true)
                  ELSE settlement - pcd END;
  dsc := CASE WHEN basis IN (0, 4) THEN e - a ELSE (ncd - settlement)::double precision END;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._bond_args_ok(settlement date, maturity date, frequency double precision, basis double precision)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT settlement < maturity AND frequency IN (1, 2, 4) AND basis IN (0, 1, 2, 3, 4) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform._bond_price(settlement date, maturity date, rate double precision, yld double precision, redemption double precision, frequency int, basis int)
RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  cp record;
  coupon double precision := 100 * rate / frequency;
  base double precision := 1 + yld / frequency;
  total double precision;
BEGIN
  cp := platform._coupon_period(settlement, maturity, frequency, basis);
  IF cp.n = 1 THEN
    RETURN (coupon + redemption) / (yld / frequency * cp.dsc / cp.e + 1) - coupon * cp.a / cp.e;
  END IF;
  total := redemption / power(base, cp.n - 1 + cp.dsc / cp.e);
  FOR k IN 1 .. cp.n LOOP
    total := total + coupon / power(base, k - 1 + cp.dsc / cp.e);
  END LOOP;
  RETURN total - coupon * cp.a / cp.e;
EXCEPTION WHEN numeric_value_out_of_range OR division_by_zero THEN
  RETURN 'NaN';
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.price(settlement date, maturity date, rate double precision, yld double precision, redemption double precision, frequency double precision, basis double precision DEFAULT 0)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN NOT platform._bond_args_ok(settlement, maturity, frequency, basis) OR rate < 0 OR yld < 0 OR redemption <= 0 THEN NULL ELSE nullif(platform._bond_price(settlement, maturity, rate, yld, redemption, frequency::int, basis::int), 'NaN')::numeric END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.yield(settlement date, maturity date, rate double precision, pr double precision, redemption double precision, frequency double precision, basis double precision DEFAULT 0)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  cp record;
  f int := frequency::int;
  lo double precision := 0;
  hi double precision := 10;
  mid double precision;
  pmid double precision;
BEGIN
  IF NOT platform._bond_args_ok(settlement, maturity, frequency, basis)
     OR rate < 0 OR pr <= 0 OR redemption <= 0 THEN
    RETURN NULL;
  END IF;
  cp := platform._coupon_period(settlement, maturity, f, basis::int);
  IF cp.n = 1 THEN
    RETURN round((((redemption / 100 + rate / f) - (pr / 100 + cp.a / cp.e * rate / f))
            / (pr / 100 + cp.a / cp.e * rate / f) * f * cp.e / (cp.e - cp.a))::numeric, 12);
  END IF;
  IF platform._bond_price(settlement, maturity, rate, lo, redemption, f, basis::int) < pr
     OR platform._bond_price(settlement, maturity, rate, hi, redemption, f, basis::int) > pr THEN
    RETURN NULL;
  END IF;
  FOR i IN 1 .. 100 LOOP
    mid := (lo + hi) / 2;
    pmid := platform._bond_price(settlement, maturity, rate, mid, redemption, f, basis::int);
    IF hi - lo < 1e-10 THEN RETURN round(mid::numeric, 12); END IF;
    IF pmid > pr THEN lo := mid; ELSE hi := mid; END IF;
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.duration(settlement date, maturity date, coupon double precision, yld double precision, frequency double precision, basis double precision DEFAULT 0)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  f int := frequency::int;
  cp record;
  n int;
  cpn double precision;
  base double precision;
  diff double precision;
  dur double precision := 0;
  p double precision := 0;
BEGIN
  IF NOT platform._bond_args_ok(settlement, maturity, frequency, basis)
     OR coupon < 0 OR yld < 0 THEN
    RETURN NULL;
  END IF;
  cp := platform._coupon_period(settlement, maturity, f, basis::int);
  n := cp.n;
  cpn := coupon * 100 / f;
  base := 1 + yld / f;
  diff := cp.dsc / cp.e - 1;
  FOR t IN 1 .. n - 1 LOOP
    dur := dur + (t + diff) * cpn / power(base, t + diff);
    p := p + cpn / power(base, t + diff);
  END LOOP;
  dur := dur + (n + diff) * (cpn + 100) / power(base, n + diff);
  p := p + (cpn + 100) / power(base, n + diff);
  RETURN (dur / p / f)::numeric;
END
$$;
