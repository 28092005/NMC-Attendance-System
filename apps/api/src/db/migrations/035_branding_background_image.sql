-- 035: Branding background image support for org portals & platform default

ALTER TABLE branding_configs
  ADD COLUMN IF NOT EXISTS background_image_key TEXT,
  ADD COLUMN IF NOT EXISTS background_opacity NUMERIC(3,2) NOT NULL DEFAULT 0.18;

ALTER TABLE site_settings
  ADD COLUMN IF NOT EXISTS platform_background_key TEXT;
