-- One ordered list of delivery terms, edited from Company settings.
CREATE TABLE IF NOT EXISTS delivery_terms (
  id integer PRIMARY KEY,
  label text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS delivery_terms_label_key ON delivery_terms (label);

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS delivery_terms text NOT NULL DEFAULT '';

INSERT INTO delivery_terms (id, label, sort_order)
SELECT
  COALESCE((SELECT MAX(id) FROM delivery_terms), 0) + row_number() OVER (ORDER BY label),
  label,
  COALESCE((SELECT MAX(sort_order) FROM delivery_terms), 0) + row_number() OVER (ORDER BY label)
FROM (
  SELECT DISTINCT btrim(delivery_terms) AS label
  FROM (
    SELECT delivery_terms FROM quotes
    UNION ALL SELECT delivery_terms FROM orders
    UNION ALL SELECT delivery_terms FROM invoices
    UNION ALL SELECT delivery_terms FROM delivery_dockets
  ) src
  WHERE btrim(COALESCE(delivery_terms, '')) <> ''
) found
WHERE NOT EXISTS (SELECT 1 FROM delivery_terms existing WHERE existing.label = found.label);

INSERT INTO delivery_terms (id, label, sort_order)
SELECT
  COALESCE((SELECT MAX(id) FROM delivery_terms), 0) + n,
  label,
  COALESCE((SELECT MAX(sort_order) FROM delivery_terms), 0) + n
FROM (VALUES
  (1, 'EXW - Ex Works Hallam (customer collect)'),
  (2, 'Delivered - freight included'),
  (3, 'Delivered - freight extra'),
  (4, 'Courier - freight extra'),
  (5, 'FIS - Free into store')
) AS defaults(n, label)
WHERE NOT EXISTS (SELECT 1 FROM delivery_terms existing WHERE existing.label = defaults.label);
