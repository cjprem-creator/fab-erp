-- Extra contacts used when emailing a document.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS accounts_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS accounts_email text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS purchasing_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS purchasing_email text NOT NULL DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS sales_name text NOT NULL DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS sales_email text NOT NULL DEFAULT '';
