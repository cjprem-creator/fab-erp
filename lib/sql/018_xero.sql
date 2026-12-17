-- Xero connection and the link from an APRP invoice back to a Xero draft.
-- Client secret and tokens are stored encrypted. This migration does not insert credentials.

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xero_invoice_id text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xero_contact_id text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xero_status text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_synced_at text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS xero_contact_id text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS xero_settings (
  id integer PRIMARY KEY,
  mode text NOT NULL DEFAULT '',
  client_id text NOT NULL DEFAULT '',
  client_secret_enc text NOT NULL DEFAULT '',
  auto_send boolean NOT NULL DEFAULT false,
  sales_account text NOT NULL DEFAULT '200',
  tax_type text NOT NULL DEFAULT 'OUTPUT',
  tenant_id text NOT NULL DEFAULT '',
  tenant_name text NOT NULL DEFAULT '',
  access_token_enc text NOT NULL DEFAULT '',
  refresh_token_enc text NOT NULL DEFAULT '',
  access_expires_at text NOT NULL DEFAULT '',
  refresh_expires_at text NOT NULL DEFAULT '',
  connected_at text NOT NULL DEFAULT '',
  accounts jsonb NOT NULL DEFAULT '[]'::jsonb,
  tax_rates jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_payment_sync_at text NOT NULL DEFAULT '',
  needs_reconnect boolean NOT NULL DEFAULT false,
  last_error text NOT NULL DEFAULT '',
  oauth_state text NOT NULL DEFAULT ''
);

INSERT INTO xero_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
