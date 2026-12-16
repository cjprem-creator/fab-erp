-- Quote numbers are prefix + plain digits, allocated from quote_number_seq.
-- Existing quote_number values are left as they are.

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('quote_prefix', 'GRQ'),
  ('quote_start', '190000')
ON CONFLICT (key) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS quote_number_seq AS bigint;

-- Next value is the configured start, or one past the highest quote that
-- already uses that prefix. setval(..., false) makes the next nextval() return it.
DO $$
DECLARE
  prefix text;
  start_at bigint;
  highest bigint;
  nxt bigint;
BEGIN
  SELECT value INTO prefix FROM settings WHERE key = 'quote_prefix';
  IF prefix IS NULL OR btrim(prefix) = '' THEN
    prefix := 'GRQ';
  END IF;
  BEGIN
    SELECT value::bigint INTO start_at FROM settings WHERE key = 'quote_start';
  EXCEPTION WHEN invalid_text_representation THEN
    start_at := 190000;
  END;
  IF start_at IS NULL THEN
    start_at := 190000;
  END IF;
  EXECUTE format(
    'SELECT MAX((substring(quote_number from %s))::bigint) FROM quotes WHERE quote_number ~ %L',
    length(prefix) + 1,
    '^' || prefix || '[0-9]+$'
  ) INTO highest;
  nxt := GREATEST(start_at, COALESCE(highest, start_at - 1) + 1);
  PERFORM setval('quote_number_seq', nxt, false);
END $$;
