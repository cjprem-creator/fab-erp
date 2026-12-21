-- Purchase orders are PO03800, PO03801, ... with no dash.
-- Existing PO numbers are left unchanged. The sequence starts at PO03800,
-- or one past the highest PO plus digits already stored.
-- Idempotent: a second run leaves the next value at or above that floor.

BEGIN;

CREATE SEQUENCE IF NOT EXISTS purchase_order_number_seq AS bigint;

DO $$
DECLARE
  highest bigint;
  nxt bigint;
BEGIN
  SELECT MAX((substring(po_number from 3))::bigint) INTO highest
  FROM purchase_orders
  WHERE po_number ~ '^PO[0-9]+$';
  nxt := GREATEST(3800, COALESCE(highest, 3799) + 1);
  PERFORM setval('purchase_order_number_seq', nxt, false);
END $$;

COMMIT;
