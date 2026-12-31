-- 007_platform_password_reset.sql
-- Allow password_reset_tokens to support the single SUPER_ADMIN (platform_users) as well as tenant users.

ALTER TABLE password_reset_tokens
  ALTER COLUMN tenant_id DROP NOT NULL,
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE password_reset_tokens
  ADD COLUMN IF NOT EXISTS platform_user_id UUID NULL REFERENCES platform_users(id) ON DELETE CASCADE;

ALTER TABLE password_reset_tokens DROP CONSTRAINT IF EXISTS chk_pw_reset_owner;
ALTER TABLE password_reset_tokens ADD CONSTRAINT chk_pw_reset_owner
  CHECK (
    (user_id IS NOT NULL AND tenant_id IS NOT NULL AND platform_user_id IS NULL)
    OR (platform_user_id IS NOT NULL AND user_id IS NULL AND tenant_id IS NULL)
  );
