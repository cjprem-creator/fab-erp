-- Print fields for quotes, orders, invoices and delivery dockets.
-- Vendor text lives in company_settings and is seeded, not hard-coded into the print.

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS valid_until text NOT NULL DEFAULT '';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS reference text NOT NULL DEFAULT '';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS delivery_terms text NOT NULL DEFAULT '';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS requested_by text NOT NULL DEFAULT '';

ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS section text NOT NULL DEFAULT '';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_terms text NOT NULL DEFAULT '';

ALTER TABLE delivery_dockets ADD COLUMN IF NOT EXISTS delivery_terms text NOT NULL DEFAULT '';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS shipping_address text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS delivery_terms text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reference text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_pct numeric NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';

ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS delivery_date text NOT NULL DEFAULT '';

INSERT INTO company_settings (key, value) VALUES
  ('name', 'Aston Precision PTY LTD'),
  ('address', '5/82-84 Melverton Drive, Hallam 3803'),
  ('phone', '03 7050 9010'),
  ('website', 'www.astonprecision.com'),
  ('email', 'sales@astonprecision.com'),
  ('abn', '96 650 608 834'),
  ('payment_details', E'PLEASE NOTE THE NEW BANK ACCOUNT DETAILS\nAston Precision PTY LTD\nBSB 802919 Account 5868479'),
  ('payment_note', 'Please remember to include the invoice number as the payment reference when making your payment. Once the payment is processed, kindly notify us via email so we can promptly confirm your order.'),
  ('trading_terms', 'For the trading terms of Aston Precision PTY LTD visit www.astonprecision.com/trading-terms'),
  ('footer_thanks', 'We genuinely appreciate your continued support! From Aston Team.')
ON CONFLICT (key) DO NOTHING;

UPDATE company_settings SET value = 'Aston Precision PTY LTD' WHERE key = 'name' AND value IN ('', 'Aston Precision');
UPDATE company_settings SET value = '96 650 608 834' WHERE key = 'abn' AND value = '';
