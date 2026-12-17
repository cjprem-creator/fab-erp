-- Customer purchase-order links on a sales order.
-- Only the Drive URL and an optional G:\ path are stored. The file stays in Google Drive.

CREATE TABLE IF NOT EXISTS order_po_files (
  id integer PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  drive_url text NOT NULL DEFAULT '',
  drive_path text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_po_files_order_id_idx ON order_po_files (order_id);
