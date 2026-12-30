-- iPad pickup signing for delivery dockets.
-- Signature PNG stays in the database. Proof photos store only a Drive link.

ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS collector_name text NOT NULL DEFAULT '';
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS signed_at timestamptz;
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS signature_png bytea;
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS photo_drive_url text NOT NULL DEFAULT '';
ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS photo_drive_id text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS pickup_devices (
  id integer PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_by integer
);

CREATE TABLE IF NOT EXISTS google_drive_settings (
  id integer PRIMARY KEY,
  refresh_token_enc text NOT NULL DEFAULT '',
  folder_id text NOT NULL DEFAULT '',
  folder_url text NOT NULL DEFAULT '',
  connected_at text NOT NULL DEFAULT '',
  oauth_state text NOT NULL DEFAULT '',
  last_error text NOT NULL DEFAULT ''
);

INSERT INTO google_drive_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
