-- BOM numbers are BOM-<part number> (BOM-AP04655). Routing numbers are RT-<part number>.
-- A part's first document keeps that number. Further documents for the same part
-- take -2, -3, and so on. Idempotent: running this again assigns the same numbers.

BEGIN;

UPDATE boms SET number = 'tmp-bom-' || id::text;
UPDATE routings SET number = 'tmp-rt-' || id::text;

DO $$
DECLARE
  rec record;
  n int;
  candidate text;
BEGIN
  FOR rec IN
    SELECT b.id, p.number AS part_number
    FROM boms b
    JOIN parts p ON p.id = b.part_id
    ORDER BY b.part_id, CASE WHEN p.bom_id = b.id THEN 0 ELSE 1 END, b.id
  LOOP
    n := 1;
    LOOP
      candidate := 'BOM-' || rec.part_number || CASE WHEN n = 1 THEN '' ELSE '-' || n::text END;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM boms WHERE number = candidate);
      n := n + 1;
    END LOOP;
    UPDATE boms SET number = candidate WHERE id = rec.id;
  END LOOP;

  FOR rec IN
    SELECT r.id, p.number AS part_number
    FROM routings r
    JOIN parts p ON p.id = r.part_id
    ORDER BY r.part_id, CASE WHEN p.routing_id = r.id THEN 0 ELSE 1 END, r.id
  LOOP
    n := 1;
    LOOP
      candidate := 'RT-' || rec.part_number || CASE WHEN n = 1 THEN '' ELSE '-' || n::text END;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM routings WHERE number = candidate);
      n := n + 1;
    END LOOP;
    UPDATE routings SET number = candidate WHERE id = rec.id;
  END LOOP;
END $$;

COMMIT;
