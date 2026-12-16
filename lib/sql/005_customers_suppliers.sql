-- Customer numbers are CN00486, CN00487, ... Routing and quote numbers are unchanged.
-- Suppliers are V00001, V00002, ... Purchase orders point at a supplier.
-- Idempotent: numbered rows keep their numbers, and a second run assigns the same next value.

BEGIN;

ALTER TABLE customers ADD COLUMN IF NOT EXISTS number text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS drive_url text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS drive_path text NOT NULL DEFAULT '';
ALTER TABLE parts ADD COLUMN IF NOT EXISTS drive_url text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS customers_number_key ON customers (number);

CREATE TABLE IF NOT EXISTS suppliers (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  name text NOT NULL,
  contact text NOT NULL DEFAULT '',
  company text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS supplier_id integer REFERENCES suppliers (id) ON DELETE SET NULL;

CREATE SEQUENCE IF NOT EXISTS customer_number_seq AS bigint;
CREATE SEQUENCE IF NOT EXISTS supplier_number_seq AS bigint;

DO $$
DECLARE
  rec record;
  nxt bigint;
  highest bigint;
  sid integer;
  existing_id integer;
BEGIN
  SELECT MAX((substring(number from 3))::bigint) INTO highest
  FROM customers
  WHERE number ~ '^CN[0-9]+$';
  nxt := GREATEST(486, COALESCE(highest, 485) + 1);
  FOR rec IN
    SELECT id FROM customers
    WHERE number IS NULL OR btrim(number) = '' OR number !~ '^CN[0-9]+$'
    ORDER BY created_at, id
  LOOP
    UPDATE customers
    SET number = 'CN' || lpad(nxt::text, 5, '0')
    WHERE id = rec.id;
    nxt := nxt + 1;
  END LOOP;
  PERFORM setval('customer_number_seq', nxt, false);

  SELECT COALESCE(MAX(id), 0) INTO sid FROM suppliers;
  SELECT MAX((substring(number from 2))::bigint) INTO highest
  FROM suppliers
  WHERE number ~ '^V[0-9]+$';
  nxt := GREATEST(1, COALESCE(highest, 0) + 1);
  FOR rec IN
    SELECT DISTINCT btrim(supplier) AS name
    FROM purchase_orders
    WHERE supplier_id IS NULL AND btrim(COALESCE(supplier, '')) <> ''
    ORDER BY 1
  LOOP
    existing_id := NULL;
    SELECT id INTO existing_id
    FROM suppliers
    WHERE lower(name) = lower(rec.name)
    ORDER BY id
    LIMIT 1;
    IF existing_id IS NULL THEN
      sid := sid + 1;
      INSERT INTO suppliers (id, number, name)
      VALUES (sid, 'V' || lpad(nxt::text, 5, '0'), rec.name);
      existing_id := sid;
      nxt := nxt + 1;
    END IF;
    UPDATE purchase_orders
    SET supplier_id = existing_id
    WHERE supplier_id IS NULL AND lower(btrim(supplier)) = lower(rec.name);
  END LOOP;
  PERFORM setval('supplier_number_seq', nxt, false);
END $$;

COMMIT;
