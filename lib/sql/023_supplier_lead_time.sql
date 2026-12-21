-- Default supplier lead time in days. Blank stays blank. Existing suppliers are unchanged.
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS default_lead_time_days integer;
CREATE UNIQUE INDEX IF NOT EXISTS suppliers_number_lower_key ON suppliers (lower(btrim(number)));
