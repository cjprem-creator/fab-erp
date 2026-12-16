-- Relational schema for APRP. Applied once, tracked in schema_migrations.

CREATE TABLE users (
  id integer PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password text NOT NULL,
  role text NOT NULL DEFAULT 'admin'
);

CREATE TABLE customers (
  id integer PRIMARY KEY,
  name text NOT NULL,
  contact text NOT NULL DEFAULT '',
  company text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE product_groups (
  id integer PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL
);

CREATE TABLE stock_items (
  id integer PRIMARY KEY,
  name text NOT NULL,
  sku text NOT NULL DEFAULT '',
  on_hand numeric NOT NULL DEFAULT 0,
  available numeric NOT NULL DEFAULT 0,
  location text NOT NULL DEFAULT 'Main',
  unit text NOT NULL DEFAULT 'pcs',
  cost numeric NOT NULL DEFAULT 0,
  product_group_id integer REFERENCES product_groups (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workstation_groups (
  id integer PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  type text NOT NULL DEFAULT 'in-house',
  hourly_rate numeric NOT NULL DEFAULT 0,
  laser boolean NOT NULL DEFAULT false
);

CREATE TABLE rates (
  id integer PRIMARY KEY,
  name text NOT NULL UNIQUE,
  value numeric NOT NULL,
  unit text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT ''
);

CREATE TABLE parts (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  name text NOT NULL,
  uom text NOT NULL DEFAULT 'pcs',
  weight numeric,
  weight_unit text NOT NULL DEFAULT 'kg',
  procured boolean NOT NULL DEFAULT false,
  not_for_sale boolean NOT NULL DEFAULT false,
  quality_control boolean NOT NULL DEFAULT false,
  serial_numbers boolean NOT NULL DEFAULT false,
  show_parts boolean NOT NULL DEFAULT false,
  standalone_mo boolean NOT NULL DEFAULT false,
  revision text NOT NULL DEFAULT '',
  file_location text NOT NULL DEFAULT '',
  bom_id integer,
  routing_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE part_prices (
  id integer PRIMARY KEY,
  part_id integer NOT NULL REFERENCES parts (id) ON DELETE CASCADE,
  min_qty numeric,
  price numeric,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE part_files (
  part_id integer NOT NULL REFERENCES parts (id) ON DELETE CASCADE,
  id integer NOT NULL,
  name text NOT NULL,
  drive_url text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (part_id, id)
);

CREATE TABLE boms (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  part_id integer NOT NULL REFERENCES parts (id) ON DELETE CASCADE,
  routing_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE routings (
  id integer PRIMARY KEY,
  number text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  part_id integer NOT NULL REFERENCES parts (id) ON DELETE CASCADE,
  bom_id integer,
  other_fixed_cost numeric,
  other_variable_cost numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bom_lines (
  bom_id integer NOT NULL REFERENCES boms (id) ON DELETE CASCADE,
  id integer NOT NULL,
  line_no integer NOT NULL,
  product_group_id integer REFERENCES product_groups (id) ON DELETE SET NULL,
  stock_id integer REFERENCES stock_items (id) ON DELETE RESTRICT,
  notes text NOT NULL DEFAULT '',
  uom text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 0,
  fixed_quantity numeric,
  PRIMARY KEY (bom_id, id)
);

CREATE TABLE routing_lines (
  routing_id integer NOT NULL REFERENCES routings (id) ON DELETE CASCADE,
  id integer NOT NULL,
  line_no integer NOT NULL,
  workstation_group_id integer REFERENCES workstation_groups (id) ON DELETE SET NULL,
  description text NOT NULL DEFAULT '',
  setup_min numeric NOT NULL DEFAULT 0,
  cycle_min numeric NOT NULL DEFAULT 0,
  fixed_cost numeric NOT NULL DEFAULT 0,
  variable_cost numeric NOT NULL DEFAULT 0,
  fixed_override boolean NOT NULL DEFAULT false,
  variable_override boolean NOT NULL DEFAULT false,
  capacity numeric NOT NULL DEFAULT 1,
  time_payment boolean NOT NULL DEFAULT false,
  piece_payment numeric,
  department text NOT NULL DEFAULT '',
  thickness_mm numeric,
  PRIMARY KEY (routing_id, id)
);

CREATE TABLE document_versions (
  id integer PRIMARY KEY,
  doc_type text NOT NULL,
  doc_id integer NOT NULL,
  version_no integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_name text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE quotes (
  id integer PRIMARY KEY,
  quote_number text NOT NULL UNIQUE,
  customer_id integer REFERENCES customers (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft',
  notes text NOT NULL DEFAULT '',
  total numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz
);

CREATE TABLE quote_items (
  id integer PRIMARY KEY,
  quote_id integer NOT NULL REFERENCES quotes (id) ON DELETE CASCADE,
  line_no integer NOT NULL DEFAULT 0,
  part_id integer REFERENCES parts (id) ON DELETE RESTRICT,
  quantity numeric NOT NULL DEFAULT 1,
  pricing_mode text NOT NULL DEFAULT 'markup',
  markup_pct numeric NOT NULL DEFAULT 0,
  margin_pct numeric NOT NULL DEFAULT 0,
  unit_cost numeric NOT NULL DEFAULT 0,
  unit_price numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  material numeric NOT NULL DEFAULT 0,
  labour numeric NOT NULL DEFAULT 0,
  subcontract numeric NOT NULL DEFAULT 0,
  setup numeric NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id integer PRIMARY KEY,
  order_number text NOT NULL UNIQUE,
  customer_id integer REFERENCES customers (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'confirmed',
  total numeric NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  due_date text NOT NULL DEFAULT '',
  part_id integer REFERENCES parts (id) ON DELETE SET NULL,
  part_number text NOT NULL DEFAULT '',
  part_name text NOT NULL DEFAULT '',
  quantity numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id integer PRIMARY KEY,
  invoice_number text NOT NULL UNIQUE,
  customer_id integer REFERENCES customers (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'unpaid',
  total numeric NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE purchase_orders (
  id integer PRIMARY KEY,
  po_number text NOT NULL UNIQUE,
  supplier text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  total numeric NOT NULL DEFAULT 0,
  expected_date text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE manufacturing_orders (
  id integer PRIMARY KEY,
  mo_number text NOT NULL UNIQUE,
  product text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'planned',
  notes text NOT NULL DEFAULT '',
  part_id integer REFERENCES parts (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE number_sequences (
  key text PRIMARY KEY,
  value integer NOT NULL
);

CREATE INDEX bom_lines_bom_id_idx ON bom_lines (bom_id, line_no);
CREATE INDEX routing_lines_routing_id_idx ON routing_lines (routing_id, line_no);
CREATE INDEX quote_items_quote_id_idx ON quote_items (quote_id, line_no);
CREATE INDEX document_versions_doc_idx ON document_versions (doc_type, doc_id, version_no);
CREATE INDEX part_files_part_id_idx ON part_files (part_id);
CREATE INDEX part_prices_part_id_idx ON part_prices (part_id, sort_order);
