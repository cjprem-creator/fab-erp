-- Company details for prints, emails, kiosk screens and the admin Company settings page.
-- Existing Aston Precision values stay as they are. Missing keys are filled with the
-- same text that used to be hard-coded. A replacement logo is stored as bytea.

INSERT INTO company_settings (key, value) VALUES
  ('name', 'Aston Precision PTY LTD'),
  ('trading_name', 'Aston Precision'),
  ('address', '5/82-84 Melverton Drive, Hallam 3803'),
  ('phone', '03 7050 9010'),
  ('website', 'www.astonprecision.com'),
  ('email', 'sales@astonprecision.com'),
  ('abn', '96 650 608 834'),
  ('payment_details', E'PLEASE NOTE THE NEW BANK ACCOUNT DETAILS\nAston Precision PTY LTD\nBSB 802919 Account 5868479'),
  ('payment_note', 'Please remember to include the invoice number as the payment reference when making your payment. Once the payment is processed, kindly notify us via email so we can promptly confirm your order.'),
  ('trading_terms', 'For the trading terms of Aston Precision PTY LTD visit www.astonprecision.com/trading-terms'),
  ('footer_thanks', 'We genuinely appreciate your continued support! From Aston Team.'),
  ('po_delivery_note', E'Note the due date, and if you cannot deliver on the specified date, please contact us asap.\n\nAll deliveries to-\nTubes and Sections - Factory 5.\nPlates and Sheets - Factory 2.\nLoad on passenger side and reverse into the driveway.\nPlease note we take deliveries, between 6:30AM and 2:30 PM Monday to Thursday and until 12:00 PM on Fridays.\n\nWe genuinely thank you for your continued support!')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS company_assets (
  kind text PRIMARY KEY,
  mime text NOT NULL DEFAULT 'image/png',
  bytes bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
