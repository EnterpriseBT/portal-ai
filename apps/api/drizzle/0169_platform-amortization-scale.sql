-- #1370: AMORTIZATION_SCHEDULE rounds each row to 12 decimal places.
--
-- 0164 multiplied the unrounded balance by the periodic rate every row, so
-- each row carried the rate's scale on top of the last: 20 places at row 1,
-- 7,180 at row 360, Postgres's 16,383 cap by row ~820. A 30-year schedule
-- was 5 MB of digits. The payment and each row's interest are now rounded
-- to 12 places (the solvers' precision), so principal and balance stay at
-- 12 too. The last row still repays the remaining balance, so the balance
-- still ends at exactly 0 and SUM(payment) = principal + SUM(interest).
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
  pay := round(CASE WHEN r = 0 THEN bal / n ELSE bal * r / (1 - power(1 + r, -n)) END, 12);
  FOR p IN 1 .. n LOOP
    int_part := round(bal * r, 12);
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
