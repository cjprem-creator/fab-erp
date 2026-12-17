-- Goods receipts and supplier bills. Existing purchase orders, suppliers and Xero settings are unchanged.

CREATE SEQUENCE IF NOT EXISTS goods_receipt_number_seq AS bigint START WITH 1;
CREATE SEQUENCE IF NOT EXISTS supplier_bill_number_seq AS bigint START WITH 1;

CREATE TABLE IF NOT EXISTS goods_receipts (
  id integer PRIMARY KEY,
  row_version integer NOT NULL DEFAULT 1,
  created_by integer,
  updated_by integer,
  number text NOT NULL UNIQUE,
  purchase_order_id integer NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  received_at text NOT NULL DEFAULT '',
  received_by integer,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS goods_receipt_lines (
  id integer PRIMARY KEY,
  goods_receipt_id integer NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  purchase_order_line_id integer,
  stock_id integer,
  quantity numeric NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS goods_receipt_files (
  id integer PRIMARY KEY,
  goods_receipt_id integer NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  drive_url text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS supplier_bills (
  id integer PRIMARY KEY,
  row_version integer NOT NULL DEFAULT 1,
  created_by integer,
  updated_by integer,
  number text NOT NULL UNIQUE,
  purchase_order_id integer REFERENCES purchase_orders (id) ON DELETE SET NULL,
  supplier_id integer REFERENCES suppliers (id) ON DELETE SET NULL,
  supplier_invoice_number text NOT NULL DEFAULT '',
  invoice_date text NOT NULL DEFAULT '',
  due_date text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  subtotal numeric NOT NULL DEFAULT 0,
  gst numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  amount_paid numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'draft',
  xero_bill_id text NOT NULL DEFAULT '',
  xero_status text NOT NULL DEFAULT '',
  last_synced_at text NOT NULL DEFAULT '',
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS supplier_bill_lines (
  id integer PRIMARY KEY,
  supplier_bill_id integer NOT NULL REFERENCES supplier_bills (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  purchase_order_line_id integer,
  stock_id integer,
  sku text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0,
  unit_price numeric NOT NULL DEFAULT 0,
  line_total numeric NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS supplier_bill_files (
  id integer PRIMARY KEY,
  supplier_bill_id integer NOT NULL REFERENCES supplier_bills (id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  drive_url text NOT NULL DEFAULT ''
);

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS xero_contact_id text NOT NULL DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS payment_terms_days integer;

ALTER TABLE xero_settings ADD COLUMN IF NOT EXISTS purchases_account text NOT NULL DEFAULT '';
ALTER TABLE xero_settings ADD COLUMN IF NOT EXISTS purchases_tax_type text NOT NULL DEFAULT 'INPUT';
