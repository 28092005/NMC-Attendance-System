-- 011_auth_temp_password_and_branding.sql
-- 1) 72h temp password expiry & forced change tracking for all roles.
-- 2) Enhanced branding options (favicon, 180x180 touch icon, layout mode, header visibility, org-editable allowlist).
-- 3) Org documents table (PDF-only agreements/invoices) with RLS.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS temp_password_expires_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ NULL;

ALTER TABLE branding_configs
  ADD COLUMN IF NOT EXISTS touch_icon_object_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS layout_mode TEXT NOT NULL DEFAULT 'CARD'
    CHECK (layout_mode IN ('CARD', 'COMPACT')),
  ADD COLUMN IF NOT EXISTS show_logo_in_header BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS show_name_in_header BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS org_admin_editable_fields JSONB NOT NULL DEFAULT '["tagline","primary_color","accent_color","layout_mode","show_logo_in_header","show_name_in_header"]'::jsonb;

CREATE TABLE IF NOT EXISTS org_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('AGREEMENT', 'INVOICE', 'PAYMENT_PROOF', 'OTHER')),
  title TEXT NOT NULL,
  object_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INT NOT NULL,
  uploaded_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_org_documents_tenant ON org_documents (tenant_id, created_at DESC);

ALTER TABLE org_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON org_documents;
CREATE POLICY tenant_isolation ON org_documents
  USING (app.is_super_admin() OR tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON org_documents TO app_runtime;
  END IF;
END
$$;
