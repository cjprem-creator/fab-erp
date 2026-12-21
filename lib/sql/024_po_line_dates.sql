-- Expected date on each purchase order line. Existing lines stay blank and use the PO due date.
ALTER TABLE purchase_order_lines ADD COLUMN IF NOT EXISTS expected_date text NOT NULL DEFAULT '';
