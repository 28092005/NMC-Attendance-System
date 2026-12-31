-- 010_enquiries_demos_notifications.sql
-- Public website settings, dynamic Enquiry Form Builder (per reference screenshot),
-- Enquiries & Demo Requests inbox, Super Admin Notification Bell, and Email/SMS Delivery Retries.

CREATE TABLE IF NOT EXISTS site_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  brand_name TEXT NOT NULL DEFAULT 'Smart QR Attendance',
  tagline TEXT NOT NULL DEFAULT 'Multi-tenant QR Attendance for Schools, PU Colleges, Hostels, Canteens & Mess',
  contact_email TEXT NOT NULL DEFAULT 'sales@campusattendance.local',
  contact_phone TEXT NOT NULL DEFAULT '+91-9000000000',
  contact_address TEXT NOT NULL DEFAULT 'Bengaluru, Karnataka, India',
  support_hours TEXT NOT NULL DEFAULT 'Mon–Sat, 9:00 AM – 6:30 PM IST',
  hero_cta_label TEXT NOT NULL DEFAULT 'Request a Demo',
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO site_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS enquiry_form_fields (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  field_key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  field_type TEXT NOT NULL DEFAULT 'TEXT'
    CHECK (field_type IN ('TEXT', 'EMAIL', 'PHONE', 'TEXTAREA', 'SELECT', 'NUMBER', 'DATE')),
  placeholder TEXT NOT NULL DEFAULT '',
  options JSONB NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_required BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO enquiry_form_fields (field_key, label, field_type, placeholder, sort_order, is_required, is_active) VALUES
  ('contact_name', 'Contact person name', 'TEXT', 'Full name', 1, TRUE, TRUE),
  ('phone', 'Phone / WhatsApp number', 'PHONE', '+91-9876543210', 2, TRUE, TRUE),
  ('email', 'Work email', 'EMAIL', 'principal@school.edu', 3, TRUE, TRUE),
  ('organization_name', 'Organization / Campus name', 'TEXT', 'e.g. Vidya Mandir Trust', 4, TRUE, TRUE),
  ('role_title', 'Your role', 'SELECT', 'Select role', 5, FALSE, TRUE),
  ('message', 'Message / Requirements', 'TEXTAREA', 'Tell us about your campus units & student count', 6, FALSE, TRUE)
ON CONFLICT (field_key) DO NOTHING;

UPDATE enquiry_form_fields
SET options = '["Principal","Trustee / Management","Administrator","IT Coordinator","Other"]'::jsonb
WHERE field_key = 'role_title' AND options IS NULL;

CREATE TABLE IF NOT EXISTS enquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  organization_name TEXT NOT NULL,
  role_title TEXT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  plan_interest_code TEXT NULL,
  message TEXT NULL,
  extra_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'NEW'
    CHECK (status IN ('NEW', 'CONTACTED', 'CONVERTED', 'CLOSED')),
  internal_notes TEXT NULL,
  ip_address INET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_enquiries_status_created ON enquiries (status, created_at DESC);

CREATE TABLE IF NOT EXISTS demo_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  organization_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  preferred_date DATE NOT NULL,
  preferred_time TEXT NOT NULL,
  plan_interest_code TEXT NULL,
  notes TEXT NULL,
  status TEXT NOT NULL DEFAULT 'NEW'
    CHECK (status IN ('NEW', 'SCHEDULED', 'COMPLETED', 'CLOSED')),
  ip_address INET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_demo_requests_status_date ON demo_requests (status, preferred_date ASC);

CREATE TABLE IF NOT EXISTS super_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL
    CHECK (category IN ('ENQUIRY', 'DEMO', 'OVERDUE', 'ONBOARDING', 'STATUS_CHANGE', 'PAYMENT', 'SYSTEM')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tenant_id UUID NULL REFERENCES tenants(id) ON DELETE SET NULL,
  entity_type TEXT NULL,
  entity_id TEXT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_super_notifications_unread ON super_notifications (is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NULL REFERENCES tenants(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'SMS', 'PUSH', 'WHATSAPP')),
  recipient TEXT NOT NULL,
  subject TEXT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'FAILED', 'RETRYING')),
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  next_retry_at TIMESTAMPTZ NULL,
  sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notif_deliveries_status ON notification_deliveries (status, next_retry_at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      site_settings, enquiry_form_fields, enquiries, demo_requests, super_notifications, notification_deliveries
    TO app_runtime;
  END IF;
END
$$;
