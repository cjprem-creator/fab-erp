-- A part can belong to one customer. Existing parts take that customer only when
-- every quote they appear on names the same customer. Idempotent: a part that
-- already has a customer is left as it is.

BEGIN;

ALTER TABLE parts ADD COLUMN IF NOT EXISTS customer_id integer REFERENCES customers (id) ON DELETE SET NULL;

UPDATE parts AS part
SET customer_id = picked.customer_id
FROM (
  SELECT item.part_id, MIN(quote.customer_id) AS customer_id
  FROM quote_items AS item
  JOIN quotes AS quote ON quote.id = item.quote_id
  WHERE item.part_id IS NOT NULL AND quote.customer_id IS NOT NULL
  GROUP BY item.part_id
  HAVING COUNT(DISTINCT quote.customer_id) = 1
) AS picked
WHERE part.id = picked.part_id
  AND part.customer_id IS NULL;

COMMIT;
