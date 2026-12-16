ALTER TABLE routing_lines ADD COLUMN IF NOT EXISTS thickness_mm numeric;

-- Idempotent: only rows still marked pounds or inches are converted.
-- Running this again leaves kilogram and millimetre rows unchanged.

UPDATE parts
SET weight = weight * 0.45359237,
    weight_unit = 'kg'
WHERE weight IS NOT NULL
  AND lower(btrim(weight_unit)) IN ('lb', 'lbs', 'pound', 'pounds');

UPDATE parts
SET weight_unit = 'kg'
WHERE lower(btrim(weight_unit)) IN ('lb', 'lbs', 'pound', 'pounds');

ALTER TABLE parts ALTER COLUMN weight_unit SET DEFAULT 'kg';

UPDATE bom_lines
SET quantity = quantity * 25.4,
    fixed_quantity = CASE WHEN fixed_quantity IS NULL THEN NULL ELSE fixed_quantity * 25.4 END,
    uom = 'mm'
WHERE lower(btrim(uom)) IN ('in', 'inch', 'inches');

UPDATE stock_items
SET on_hand = on_hand * 25.4,
    available = available * 25.4,
    unit = 'mm'
WHERE lower(btrim(unit)) IN ('in', 'inch', 'inches');

UPDATE parts
SET uom = 'mm'
WHERE lower(btrim(uom)) IN ('in', 'inch', 'inches');

UPDATE rates
SET value = value / 0.45359237,
    unit = '$/kg'
WHERE lower(btrim(unit)) IN ('$/lb', '$/lbs', '$/pound', 'usd/lb');
