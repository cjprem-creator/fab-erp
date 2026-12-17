-- Works orders, delivery dockets and tax invoices after a sales order.
-- Idempotent. Existing orders, parts and the old invoice rows are kept.

CREATE SEQUENCE IF NOT EXISTS works_order_number_seq START WITH 1;
CREATE SEQUENCE IF NOT EXISTS delivery_docket_number_seq START WITH 3500;
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START WITH 3600;

CREATE TABLE IF NOT EXISTS works_orders (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  order_id integer REFERENCES orders (id) ON DELETE CASCADE,
  order_item_id integer,
  customer_id integer,
  part_id integer,
  part_number text NOT NULL DEFAULT '',
  part_name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 1,
  due_date text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'not_started',
  finished_qty numeric NOT NULL DEFAULT 0,
  finished_at text NOT NULL DEFAULT '',
  bom_id integer,
  routing_id integer,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS works_order_materials (
  id integer PRIMARY KEY,
  works_order_id integer NOT NULL REFERENCES works_orders (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  stock_id integer,
  sku text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS works_order_operations (
  id integer PRIMARY KEY,
  works_order_id integer NOT NULL REFERENCES works_orders (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  description text NOT NULL DEFAULT '',
  setup_min numeric NOT NULL DEFAULT 0,
  cycle_min numeric NOT NULL DEFAULT 0,
  done boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS delivery_dockets (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  order_id integer REFERENCES orders (id) ON DELETE SET NULL,
  customer_id integer,
  address text NOT NULL DEFAULT '',
  customer_po text NOT NULL DEFAULT '',
  docket_date text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  notes text NOT NULL DEFAULT '',
  packages integer NOT NULL DEFAULT 0,
  delivered_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS delivery_docket_lines (
  id integer PRIMARY KEY,
  docket_id integer NOT NULL REFERENCES delivery_dockets (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  order_item_id integer,
  part_id integer,
  part_number text NOT NULL DEFAULT '',
  part_name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT 'pcs'
);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS order_id integer;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal numeric NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS gst numeric NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_at text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS billing_address text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_po text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS invoice_date text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS invoice_lines (
  id integer PRIMARY KEY,
  invoice_id integer NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  order_item_id integer,
  docket_id integer,
  part_id integer,
  part_number text NOT NULL DEFAULT '',
  part_name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT 'pcs',
  unit_price numeric NOT NULL DEFAULT 0,
  line_total numeric NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS invoice_dockets (
  invoice_id integer NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  docket_id integer NOT NULL REFERENCES delivery_dockets (id) ON DELETE CASCADE,
  PRIMARY KEY (invoice_id, docket_id)
);

CREATE TABLE IF NOT EXISTS company_settings (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT ''
);

INSERT INTO company_settings (key, value) VALUES
  ('name', 'Aston Precision'),
  ('abn', '')
ON CONFLICT (key) DO NOTHING;
