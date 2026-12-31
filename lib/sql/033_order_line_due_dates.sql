-- Per-line due date on sales order items. NULL means the line inherits the order due date.
-- Existing lines stay NULL so they keep showing the order's main due date.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS due_date text;
