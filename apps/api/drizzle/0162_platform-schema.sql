-- #1370: the platform function library, part 1: the schema and the simple
-- families (math, text, date, logic, ratios). Later migrations add the
-- financial, aggregate and period families.
--
-- Agent SQL can't qualify a function name, so every session that evaluates
-- SQL puts this schema on its search path (`applyPlatformSqlScope`:
-- `platform, public`). pg_catalog stays implicitly first, so a function
-- Postgres already has (trim, round) never changes meaning: a function here
-- either adds overloads Postgres lacks (min/max with 2+ arguments) or has a
-- name Postgres doesn't use.
--
-- Every function is pure, or reads only the caller's own session (TODAY), and
-- runs as the caller (SECURITY INVOKER), so the schema is usable by PUBLIC:
-- the SQL reader role needs nothing granted, even when an operator
-- provisions it after this migration. Only the migrating role creates here.
--
-- Bodies are inlinable SQL (no SET clause), so IF/IFS/SWITCH short-circuit
-- row by row like a CASE. LEAST/GREATEST/CASE/NULLIF are grammar constructs
-- and are written bare; function calls are schema-qualified. Every NULL a
-- function returns is documented in core's FUNCTION_LIBRARY (`nullWhen`).
-- Idempotent.
CREATE SCHEMA IF NOT EXISTS platform;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA platform FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA platform TO PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.min(value1 anycompatible, value2 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT LEAST(value1, value2) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.min(value1 anycompatible, value2 anycompatible, VARIADIC more anycompatiblearray)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT LEAST(value1, value2, (SELECT pg_catalog.min(v) FROM pg_catalog.unnest(more) AS v)) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.max(value1 anycompatible, value2 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT GREATEST(value1, value2) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.max(value1 anycompatible, value2 anycompatible, VARIADIC more anycompatiblearray)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT GREATEST(value1, value2, (SELECT pg_catalog.max(v) FROM pg_catalog.unnest(more) AS v)) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.substitute(text text, old_text text, new_text text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.replace(text, old_text, new_text) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.datediff(start_date date, end_date date, unit text DEFAULT 'day')
RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE pg_catalog.lower(unit)
    WHEN 'day' THEN end_date - start_date
    WHEN 'month' THEN (pg_catalog.date_part('year', pg_catalog.age(end_date, start_date)) * 12
                      + pg_catalog.date_part('month', pg_catalog.age(end_date, start_date)))::integer
    WHEN 'year' THEN pg_catalog.date_part('year', pg_catalog.age(end_date, start_date))::integer
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.datediff(start_date timestamptz, end_date timestamptz, unit text DEFAULT 'day')
RETURNS integer LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT platform.datediff(start_date::date, end_date::date, unit) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.edate(start_date date, months integer)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (start_date + pg_catalog.make_interval(months => months))::date $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.edate(start_date timestamptz, months integer)
RETURNS date LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT platform.edate(start_date::date, months) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.eomonth(start_date date, months integer)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (pg_catalog.date_trunc('month', start_date + pg_catalog.make_interval(months => months)) + interval '1 month - 1 day')::date $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.eomonth(start_date timestamptz, months integer)
RETURNS date LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT platform.eomonth(start_date::date, months) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.weekday(day date, return_type integer DEFAULT 1)
RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE return_type
    WHEN 1 THEN pg_catalog.date_part('dow', day)::integer + 1
    WHEN 2 THEN pg_catalog.date_part('isodow', day)::integer
    WHEN 3 THEN pg_catalog.date_part('isodow', day)::integer - 1
  END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.weekday(day timestamptz, return_type integer DEFAULT 1)
RETURNS integer LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT platform.weekday(day::date, return_type) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.today()
RETURNS date LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT CURRENT_DATE $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.if(condition boolean, then_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition THEN then_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.if(condition boolean, then_value anycompatible, else_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition THEN then_value ELSE else_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible, condition6 boolean, value6 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 WHEN condition6 THEN value6 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible, condition6 boolean, value6 anycompatible, condition7 boolean, value7 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 WHEN condition6 THEN value6 WHEN condition7 THEN value7 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible, condition6 boolean, value6 anycompatible, condition7 boolean, value7 anycompatible, condition8 boolean, value8 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 WHEN condition6 THEN value6 WHEN condition7 THEN value7 WHEN condition8 THEN value8 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible, condition6 boolean, value6 anycompatible, condition7 boolean, value7 anycompatible, condition8 boolean, value8 anycompatible, condition9 boolean, value9 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 WHEN condition6 THEN value6 WHEN condition7 THEN value7 WHEN condition8 THEN value8 WHEN condition9 THEN value9 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.ifs(condition1 boolean, value1 anycompatible, condition2 boolean, value2 anycompatible, condition3 boolean, value3 anycompatible, condition4 boolean, value4 anycompatible, condition5 boolean, value5 anycompatible, condition6 boolean, value6 anycompatible, condition7 boolean, value7 anycompatible, condition8 boolean, value8 anycompatible, condition9 boolean, value9 anycompatible, condition10 boolean, value10 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE WHEN condition1 THEN value1 WHEN condition2 THEN value2 WHEN condition3 THEN value3 WHEN condition4 THEN value4 WHEN condition5 THEN value5 WHEN condition6 THEN value6 WHEN condition7 THEN value7 WHEN condition8 THEN value8 WHEN condition9 THEN value9 WHEN condition10 THEN value10 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible, match9 anyelement, value9 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible, match9 anyelement, value9 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible, match9 anyelement, value9 anycompatible, match10 anyelement, value10 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 WHEN match10 THEN value10 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression anyelement, match1 anyelement, value1 anycompatible, match2 anyelement, value2 anycompatible, match3 anyelement, value3 anycompatible, match4 anyelement, value4 anycompatible, match5 anyelement, value5 anycompatible, match6 anyelement, value6 anycompatible, match7 anyelement, value7 anycompatible, match8 anyelement, value8 anycompatible, match9 anyelement, value9 anycompatible, match10 anyelement, value10 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 WHEN match10 THEN value10 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible, match9 text, value9 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible, match9 text, value9 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible, match9 text, value9 anycompatible, match10 text, value10 anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 WHEN match10 THEN value10 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.switch(expression text, match1 text, value1 anycompatible, match2 text, value2 anycompatible, match3 text, value3 anycompatible, match4 text, value4 anycompatible, match5 text, value5 anycompatible, match6 text, value6 anycompatible, match7 text, value7 anycompatible, match8 text, value8 anycompatible, match9 text, value9 anycompatible, match10 text, value10 anycompatible, default_value anycompatible)
RETURNS anycompatible LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE expression WHEN match1 THEN value1 WHEN match2 THEN value2 WHEN match3 THEN value3 WHEN match4 THEN value4 WHEN match5 THEN value5 WHEN match6 THEN value6 WHEN match7 THEN value7 WHEN match8 THEN value8 WHEN match9 THEN value9 WHEN match10 THEN value10 ELSE default_value END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.margin(revenue numeric, cost numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (revenue - cost) / NULLIF(revenue, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.growth_rate(current_value numeric, prior_value numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT (current_value - prior_value) / NULLIF(prior_value, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.change(current_value numeric, prior_value numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT current_value - prior_value $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.share_of_total(part numeric, total numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT part / NULLIF(total, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.per_unit(amount numeric, units numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT amount / NULLIF(units, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.cap_rate(noi numeric, value numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT noi / NULLIF(value, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.debt_yield(noi numeric, loan numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT noi / NULLIF(loan, 0) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.dscr(noi numeric, debt_service numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT noi / NULLIF(debt_service, 0) $$;
