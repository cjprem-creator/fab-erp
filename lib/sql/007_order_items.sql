-- Customer orders can have several part lines. Each existing order's single part
-- becomes one line. Header columns stay so older reads still see the first part.
-- Idempotent: an order that already has lines is left alone.

BEGIN;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS quote_id integer REFERENCES quotes (id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_po text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS order_items (
  id integer PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  part_id integer REFERENCES parts (id) ON DELETE SET NULL,
  part_number text NOT NULL DEFAULT '',
  part_name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 1,
  unit_price numeric NOT NULL DEFAULT 0,
  line_total numeric NOT NULL DEFAULT 0,
  bom_id integer,
  routing_id integer,
  quote_item_id integer
);

INSERT INTO order_items (
  id, order_id, line_no, part_id, part_number, part_name, quantity, unit_price, line_total
)
SELECT
  base.max_id + missing.n,
  missing.id,
  0,
  missing.part_id,
  COALESCE(missing.part_number, ''),
  COALESCE(missing.part_name, ''),
  CASE WHEN missing.quantity IS NOT NULL AND missing.quantity > 0 THEN missing.quantity ELSE 1 END,
  CASE
    WHEN missing.quantity IS NOT NULL AND missing.quantity > 0 THEN missing.total / missing.quantity
    ELSE missing.total
  END,
  missing.total
FROM (
  SELECT orders.*, row_number() OVER (ORDER BY orders.id) AS n
  FROM orders
  WHERE NOT EXISTS (SELECT 1 FROM order_items WHERE order_items.order_id = orders.id)
) AS missing
CROSS JOIN (SELECT COALESCE(MAX(id), 0) AS max_id FROM order_items) AS base;

COMMIT;
