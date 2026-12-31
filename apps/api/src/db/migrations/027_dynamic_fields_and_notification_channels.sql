-- 027: Dynamic custom fields (site_settings, tenants) + SMTP-first Notification Channels + org delivery modes

ALTER TABLE site_settings
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS auth_delivery_mode TEXT NOT NULL DEFAULT 'INHERIT_PLATFORM';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tenants_auth_delivery_mode_check'
  ) THEN
    ALTER TABLE tenants
      ADD CONSTRAINT tenants_auth_delivery_mode_check
      CHECK (auth_delivery_mode IN ('INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED'));
  END IF;
END $$;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS require_first_login_pw_change BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS platform_notification_channels (
  channel TEXT PRIMARY KEY CHECK (channel IN ('SMTP', 'WHATSAPP', 'SMS')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  secret_encrypted TEXT NULL,
  last_tested_at TIMESTAMPTZ NULL,
  last_test_status TEXT NULL CHECK (last_test_status IS NULL OR last_test_status IN ('PASSED', 'FAILED')),
  last_test_error TEXT NULL,
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO platform_notification_channels (channel, enabled, config_json)
VALUES
  ('SMTP', FALSE, '{"host":"","port":587,"encryption":"TLS","username":"","from_name":"Smart QR Attendance","from_email":"","reply_to":""}'::jsonb),
  ('WHATSAPP', FALSE, '{"provider":"META_CLOUD","phone_number_id":"","template_name":""}'::jsonb),
  ('SMS', FALSE, '{"gateway":"MSG91","sender_id":"","dlt_template_id":""}'::jsonb)
ON CONFLICT (channel) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_prt_otp_created ON password_reset_tokens (otp_hash, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON platform_notification_channels TO app_runtime;
GRANT ALL PRIVILEGES ON platform_notification_channels TO app_migrator;
