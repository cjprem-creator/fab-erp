-- One-time cleanup of part descriptions stored before notes were split out.
-- Only rows linked to a part whose current name is non-empty are changed, and
-- only when the stored text is the old combined form: it starts with that name
-- and continues with more text. Invoice lines are left unchanged.
-- Prices, quantities and statuses are not touched.

UPDATE order_items AS item
SET part_name = part.name
FROM parts AS part
WHERE item.part_id = part.id
  AND btrim(part.name) <> ''
  AND left(item.part_name, char_length(part.name)) = part.name
  AND char_length(item.part_name) > char_length(part.name);

UPDATE orders AS ord
SET part_name = part.name
FROM parts AS part
WHERE ord.part_id = part.id
  AND btrim(part.name) <> ''
  AND left(ord.part_name, char_length(part.name)) = part.name
  AND char_length(ord.part_name) > char_length(part.name);

UPDATE works_orders AS wo
SET part_name = part.name
FROM parts AS part
WHERE wo.part_id = part.id
  AND btrim(part.name) <> ''
  AND left(wo.part_name, char_length(part.name)) = part.name
  AND char_length(wo.part_name) > char_length(part.name);

UPDATE delivery_docket_lines AS line
SET part_name = part.name
FROM parts AS part
WHERE line.part_id = part.id
  AND btrim(part.name) <> ''
  AND left(line.part_name, char_length(part.name)) = part.name
  AND char_length(line.part_name) > char_length(part.name);
