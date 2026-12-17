-- User profile fields and who created or last edited a record.
-- Existing rows keep their ids, usernames and password hashes. New columns default so nothing is rewritten.

ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_key ON users (lower(username));

ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE parts ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE parts ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE boms ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE boms ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE routings ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE routings ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE works_orders ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE works_orders ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS updated_by integer;
ALTER TABLE manufacturing_orders ADD COLUMN IF NOT EXISTS created_by integer;
ALTER TABLE manufacturing_orders ADD COLUMN IF NOT EXISTS updated_by integer;
