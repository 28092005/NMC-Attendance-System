-- 044: Full Teaching & Non-Teaching Staff details on people + middle_name on users

ALTER TABLE people
  ADD COLUMN IF NOT EXISTS staff_category TEXT NOT NULL DEFAULT 'TEACHING',
  ADD COLUMN IF NOT EXISTS subject_name TEXT,
  ADD COLUMN IF NOT EXISTS education_details TEXT,
  ADD COLUMN IF NOT EXISTS designation TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS joining_date DATE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'people_staff_category_check'
  ) THEN
    ALTER TABLE people
      ADD CONSTRAINT people_staff_category_check
      CHECK (staff_category IN ('TEACHING', 'NON_TEACHING'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_people_staff_category ON people (tenant_id, institution_id, person_type, staff_category);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS middle_name TEXT;
