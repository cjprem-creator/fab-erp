-- Pickup can save proof photos before the collector signs.
-- Drive file links stay out of Faber-X; photos are found later by docket number.
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS photos_saved_at timestamptz;
