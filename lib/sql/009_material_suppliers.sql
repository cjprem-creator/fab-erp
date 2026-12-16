-- Supplier prices for procured materials, and purchase-order lines.
-- Idempotent: existing stock, suppliers and purchase orders are left in place.

ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS procured boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS material_suppliers (
  id integer PRIMARY KEY,
  stock_id integer NOT NULL REFERENCES stock_items (id) ON DELETE CASCADE,
  supplier_id integer NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
  price numeric NOT NULL DEFAULT 0,
  supplier_part_no text NOT NULL DEFAULT '',
  lead_time_days integer,
  moq numeric,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (stock_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id integer PRIMARY KEY,
  purchase_order_id integer NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  stock_id integer REFERENCES stock_items (id) ON DELETE SET NULL,
  sku text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 1,
  unit_price numeric NOT NULL DEFAULT 0,
  line_total numeric NOT NULL DEFAULT 0,
  supplier_part_no text NOT NULL DEFAULT ''
);
