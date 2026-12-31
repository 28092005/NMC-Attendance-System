-- 029: Class Teacher vs Non-Class Teacher scoping, role-based access hardening, and Principal leave routing

-- 1. Add class/section assignment scope to users
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS teacher_scope TEXT NOT NULL DEFAULT 'ALL_CLASSES',
  ADD COLUMN IF NOT EXISTS assigned_classes TEXT[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_teacher_scope_check'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_teacher_scope_check
      CHECK (teacher_scope = ANY (ARRAY['ALL_CLASSES'::text, 'CLASS_TEACHER'::text, 'NON_CLASS_VIEW_ALL'::text]));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_teacher_scope ON users(tenant_id, institution_id, teacher_scope);

-- 2. Extend staff_leave_requests to support PENDING_PRINCIPAL routing, requester role & class context
ALTER TABLE staff_leave_requests
  ADD COLUMN IF NOT EXISTS applicant_role TEXT,
  ADD COLUMN IF NOT EXISTS class_section TEXT;

ALTER TABLE staff_leave_requests
  DROP CONSTRAINT IF EXISTS staff_leave_requests_status_check;

ALTER TABLE staff_leave_requests
  ADD CONSTRAINT staff_leave_requests_status_check
  CHECK (status = ANY (ARRAY['PENDING'::text, 'PENDING_PRINCIPAL'::text, 'APPROVED'::text, 'REJECTED'::text, 'CANCELLED'::text]));

ALTER TABLE staff_leave_requests
  ALTER COLUMN status SET DEFAULT 'PENDING_PRINCIPAL'::text;

-- Upgrade any existing PENDING leave requests cleanly to PENDING_PRINCIPAL so Principal sees a uniform queue
UPDATE staff_leave_requests SET status = 'PENDING_PRINCIPAL' WHERE status = 'PENDING';

-- 3. Register explicit cards.design permission so ID Card Designer is independent of Gate Passes
INSERT INTO permissions (module, action, description)
VALUES
  ('cards', 'design', 'Design and customize ID card & QR templates'),
  ('cards', 'delete', 'Delete or deactivate ID cards and templates'),
  ('passes', 'delete', 'Delete or void gate pass records'),
  ('leave', 'delete', 'Delete leave or substitution records'),
  ('attendance', 'delete', 'Delete draft class attendance rolls')
ON CONFLICT (module, action) DO NOTHING;

-- 4. Ensure runtime & migrator roles retain required privileges
GRANT SELECT, INSERT, UPDATE, DELETE ON users, roles, staff_leave_requests, gate_pass_requests, permissions, role_permissions TO app_runtime;
GRANT ALL PRIVILEGES ON users, roles, staff_leave_requests, gate_pass_requests, permissions, role_permissions TO app_migrator;
