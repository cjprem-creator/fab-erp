-- Manual customer numbers and the extra customer fields from the MRPeasy export.
-- Additive only. Existing customer numbers, names and Drive fields are left as they are.

ALTER TABLE customers ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS abn text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_started text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS next_contact text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_manager text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS web text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_address text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS trade_credit_limit numeric;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS available_credit numeric;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tax_rate numeric;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_discount numeric;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS unallocated_prepayments numeric;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS b2b_portal text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_first_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_last_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_company text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_line1 text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_line2 text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_city text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_state text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_postal_code text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_country text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_phone text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_first_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_last_name text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_company text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_line1 text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_line2 text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_city text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_state text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_postal_code text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_country text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_phone text NOT NULL DEFAULT '';
