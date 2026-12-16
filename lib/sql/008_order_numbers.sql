-- Customer orders are SO03930, SO03931, ... with no dash.
-- Orders that are not already SO plus digits are renumbered in creation order,
-- starting at SO03930 or just after the highest SO number already stored.
-- Idempotent: a second run leaves SO numbers unchanged and sets the same next value.

BEGIN;

CREATE SEQUENCE IF NOT EXISTS order_number_seq AS bigint;

DO $$
DECLARE
  rec record;
  nxt bigint;
  highest bigint;
BEGIN
  SELECT MAX((substring(order_number from 3))::bigint) INTO highest
  FROM orders
  WHERE order_number ~ '^SO[0-9]+$';
  nxt := GREATEST(3930, COALESCE(highest, 3929) + 1);

  FOR rec IN
    SELECT id
    FROM orders
    WHERE order_number IS NULL OR order_number !~ '^SO[0-9]+$'
    ORDER BY created_at NULLS FIRST, id
  LOOP
    UPDATE orders
    SET order_number = 'SO' || lpad(nxt::text, 5, '0')
    WHERE id = rec.id;
    nxt := nxt + 1;
  END LOOP;

  PERFORM setval('order_number_seq', nxt, false);
END $$;

COMMIT;
