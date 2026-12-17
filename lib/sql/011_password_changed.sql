-- When the password changes, older login tokens stop working.
-- Idempotent: existing password hashes are left as they are.

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
