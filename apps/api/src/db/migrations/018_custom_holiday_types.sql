-- 018_custom_holiday_types.sql
-- Relaxes holiday_calendar.holiday_type CHECK constraint so Admins can add custom Event Types
-- (e.g. Sports Day, PTM, Workshop, Annual Day) beyond the 5 default presets.

ALTER TABLE holiday_calendar
  DROP CONSTRAINT IF EXISTS holiday_calendar_holiday_type_check;

ALTER TABLE holiday_calendar
  ADD CONSTRAINT holiday_calendar_holiday_type_check
  CHECK (char_length(trim(holiday_type)) >= 2 AND char_length(holiday_type) <= 50);
