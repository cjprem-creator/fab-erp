-- Per-user page permissions. NULL means the role defaults, so existing users keep today's access.
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions jsonb;
