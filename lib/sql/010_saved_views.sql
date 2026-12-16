-- Named filter and sort views, one set per user and list.
-- Idempotent: existing rows are left in place.

CREATE TABLE IF NOT EXISTS saved_views (
  id integer PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  module text NOT NULL,
  name text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, module, name)
);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS due_date text NOT NULL DEFAULT '';
ALTER TABLE manufacturing_orders ADD COLUMN IF NOT EXISTS due_date text NOT NULL DEFAULT '';
