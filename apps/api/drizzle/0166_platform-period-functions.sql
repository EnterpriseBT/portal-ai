-- #1370: PERIOD_OF, PERIOD_START and PERIOD_END. Each reads the org's
-- period view `pg_temp._period_set_periods`, which every SQL session builds
-- for its own organization (`applyPlatformSqlScope`), so a function sees
-- only that org's calendar and needs no SECURITY DEFINER or setting. The
-- view holds the org's stored sets and, under `fiscal_year`, its marked
-- fiscal set. The built-in calendar sets (and `fiscal_year` with no marked
-- set) don't depend on the org: they're computed here by date arithmetic,
-- over the 1950-2149 span `period-set.util.ts` generates, with its names.
-- A key that names no set raises 22023 `unknown period set: ...`, which
-- the API turns into its `unknown_period_set` refusal. PARALLEL RESTRICTED:
-- a parallel worker can't read a temp view.
CREATE OR REPLACE FUNCTION platform._period(d date, set_key text, n integer)
RETURNS TABLE(name text, start_date date, end_date date)
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED
AS $$
DECLARE
  k text := set_key;
  months integer;
  s date;
  held date;
  known text;
BEGIN
  IF d IS NULL OR k IS NULL OR n IS NULL THEN
    RETURN;
  END IF;
  IF k = 'fiscal_year' AND NOT EXISTS (
    SELECT 1 FROM pg_temp._period_set_periods v WHERE v.set_key = 'fiscal_year'
  ) THEN
    k := 'calendar_year';
  END IF;

  IF k IN ('calendar_year', 'calendar_quarter', 'calendar_month') THEN
    IF d < DATE '1950-01-01' OR d > DATE '2149-12-31' THEN
      RETURN;
    END IF;
    months := CASE k WHEN 'calendar_year' THEN 12 WHEN 'calendar_quarter' THEN 3 ELSE 1 END;
    s := (pg_catalog.date_trunc(
            CASE k WHEN 'calendar_year' THEN 'year' WHEN 'calendar_quarter' THEN 'quarter' ELSE 'month' END,
            d::timestamp
          ) + pg_catalog.make_interval(months => months * n))::date;
    IF s < DATE '1950-01-01' OR s > DATE '2149-12-31' THEN
      RETURN;
    END IF;
    name := CASE k
      WHEN 'calendar_year' THEN pg_catalog.to_char(s, 'YYYY')
      WHEN 'calendar_quarter' THEN pg_catalog.to_char(s, 'YYYY') || ' Q' || pg_catalog.to_char(s, 'Q')
      ELSE pg_catalog.to_char(s, 'Mon YYYY')
    END;
    start_date := s;
    end_date := (s + pg_catalog.make_interval(months => months) - INTERVAL '1 day')::date;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT v.start_date INTO held
  FROM pg_temp._period_set_periods v
  WHERE v.set_key = k AND v.start_date <= d AND v.end_date >= d
  ORDER BY v.start_date DESC
  LIMIT 1;
  IF held IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_temp._period_set_periods v WHERE v.set_key = k) THEN
      SELECT pg_catalog.string_agg(x, ', ' ORDER BY x) INTO known
      FROM (
        SELECT DISTINCT v.set_key AS x FROM pg_temp._period_set_periods v
        UNION
        SELECT unnest(ARRAY['fiscal_year', 'calendar_year', 'calendar_quarter', 'calendar_month'])
      ) keys;
      RAISE EXCEPTION USING
        ERRCODE = '22023',
        MESSAGE = pg_catalog.format('unknown period set: %L. Known: %s', k, known);
    END IF;
    RETURN;
  END IF;

  IF n = 0 THEN
    RETURN QUERY
      SELECT v.name, v.start_date, v.end_date FROM pg_temp._period_set_periods v
      WHERE v.set_key = k AND v.start_date = held
      LIMIT 1;
  ELSIF n > 0 THEN
    RETURN QUERY
      SELECT v.name, v.start_date, v.end_date FROM pg_temp._period_set_periods v
      WHERE v.set_key = k AND v.start_date > held
      ORDER BY v.start_date
      LIMIT 1 OFFSET n - 1;
  ELSE
    RETURN QUERY
      SELECT v.name, v.start_date, v.end_date FROM pg_temp._period_set_periods v
      WHERE v.set_key = k AND v.start_date < held
      ORDER BY v.start_date DESC
      LIMIT 1 OFFSET -n - 1;
  END IF;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_of(d date, set_key text, n integer DEFAULT 0)
RETURNS text LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT p.name FROM platform._period(d, set_key, n) p $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_of(d timestamptz, set_key text, n integer DEFAULT 0)
RETURNS text LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT platform.period_of(d::date, set_key, n) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_start(d date, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT p.start_date FROM platform._period(d, set_key, n) p $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_start(d timestamptz, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT platform.period_start(d::date, set_key, n) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_end(d date, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT p.end_date FROM platform._period(d, set_key, n) p $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.period_end(d timestamptz, set_key text, n integer DEFAULT 0)
RETURNS date LANGUAGE sql STABLE PARALLEL RESTRICTED
AS $$ SELECT platform.period_end(d::date, set_key, n) $$;
