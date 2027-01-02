-- Add structured split name columns on people (Students/Parents/Staff) and users (Staff/Users)
-- while keeping full_name and guardian_name synchronized for full backward compatibility.

ALTER TABLE people
  ADD COLUMN IF NOT EXISTS first_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS middle_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS guardian_first_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS guardian_middle_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS guardian_last_name TEXT NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS first_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_name TEXT NULL;
