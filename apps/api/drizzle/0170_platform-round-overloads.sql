-- #1370 (adversarial walk): ROUND(x, digits) over a float. Postgres has
-- round(numeric, integer) and a one-argument round(double precision), so
-- ROUND(avg(x)::float8, 2), ROUND over a float column or a float
-- expression was refused as wrong argument types. These overloads convert
-- to numeric and call the native form, so rounding is the numeric form's
-- (halves away from zero) and the result is numeric.
--
-- The integer and bigint overloads keep a whole-number argument exact:
-- without them it would resolve to the float overload (float8 is the
-- numeric category's preferred type) and lose digits past 2^53. A numeric
-- argument still matches the native round(numeric, integer) exactly.
CREATE OR REPLACE FUNCTION platform.round(value double precision, digits integer)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.round(value::numeric, digits) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.round(value integer, digits integer)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.round(value::numeric, digits) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.round(value bigint, digits integer)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT pg_catalog.round(value::numeric, digits) $$;
