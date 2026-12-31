-- 031: Separate teacher view_classes vs edit (assigned_classes) + KSEAB/SATS govt portal config

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS view_classes TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS govt_portal_config JSONB NOT NULL DEFAULT '{}'::jsonb;

GRANT SELECT, INSERT, UPDATE, DELETE ON users, institutions, features, plan_features TO app_runtime;
GRANT ALL PRIVILEGES ON users, institutions, features, plan_features TO app_migrator;
