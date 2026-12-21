-- Part notes. Existing part descriptions are left unchanged.
ALTER TABLE parts ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';
