-- Allow decimal quiet zone modules (e.g. 4.5) while keeping minimum >= 4
ALTER TABLE card_templates
  ALTER COLUMN quiet_zone_modules TYPE NUMERIC(4,2)
  USING quiet_zone_modules::numeric(4,2);
