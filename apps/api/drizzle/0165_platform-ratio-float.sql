-- #1370: double precision overloads of the slice-2 ratio functions, so a
-- float column or expression (avg(), a float8 cast) resolves. Each converts
-- to numeric and calls the numeric form, so the arithmetic, the NULLIF guard
-- and the numeric result are the numeric form's. An exact numeric call still
-- picks the numeric form; integer arguments now resolve here (float8 is the
-- numeric category's preferred type) and convert exactly, so their results
-- don't change.
CREATE OR REPLACE FUNCTION platform.margin(revenue double precision, cost double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.margin(revenue::numeric, cost::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.growth_rate(current_value double precision, prior_value double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.growth_rate(current_value::numeric, prior_value::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.change(current_value double precision, prior_value double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.change(current_value::numeric, prior_value::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.share_of_total(part double precision, total double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.share_of_total(part::numeric, total::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.per_unit(amount double precision, units double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.per_unit(amount::numeric, units::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.cap_rate(noi double precision, value double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.cap_rate(noi::numeric, value::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.debt_yield(noi double precision, loan double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.debt_yield(noi::numeric, loan::numeric) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.dscr(noi double precision, debt_service double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT platform.dscr(noi::numeric, debt_service::numeric) $$;
