-- Last Collated / By line item choice for each user.
ALTER TABLE users ADD COLUMN IF NOT EXISTS list_modes jsonb NOT NULL DEFAULT '{}'::jsonb;
