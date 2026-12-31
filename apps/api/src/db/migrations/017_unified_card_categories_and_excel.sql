-- 017_unified_card_categories_and_excel.sql
-- Safe additive migration enabling unified per-category card templates (STUDENT, STAFF, QR_ID)
-- and persistent per-category Excel column/format configurations on card_templates.
-- Zero destructive changes; preserves all existing templates and FORCE RLS isolation.

ALTER TABLE card_templates
  ADD COLUMN IF NOT EXISTS card_category TEXT NOT NULL DEFAULT 'STUDENT';

ALTER TABLE card_templates
  ADD COLUMN IF NOT EXISTS excel_config JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_card_templates_category'
  ) THEN
    ALTER TABLE card_templates
      ADD CONSTRAINT chk_card_templates_category
      CHECK (card_category IN ('STUDENT', 'STAFF', 'QR_ID'));
  END IF;
END
$$;

-- Normalize existing default rows to STUDENT category and keep unique index per institution+category
CREATE UNIQUE INDEX IF NOT EXISTS uq_card_template_inst_category
  ON card_templates (tenant_id, institution_id, card_category);

-- Seed STAFF card template for every existing institution (aligned with its existing branding/default card)
INSERT INTO card_templates (
  tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
  include_back, show_fields, back_fields, primary_color, accent_color,
  qr_size_mm, quiet_zone_modules, show_cut_lines, show_scissors_icon, print_note,
  design_config, excel_config, is_default
)
SELECT
  i.tenant_id,
  i.id,
  'Staff ID Card',
  'STAFF',
  COALESCE(ct.orientation, 'HORIZONTAL'),
  COALESCE(ct.card_size, 'CR80'),
  COALESCE(ct.width_mm, 85.60),
  COALESCE(ct.height_mm, 54.00),
  COALESCE(ct.include_back, TRUE),
  '["photo","full_name","unique_id","person_type","class_section","blood_group","phone","qr"]'::jsonb,
  COALESCE(ct.back_fields, '["institution_address","emergency_phone","instructions"]'::jsonb),
  COALESCE(ct.primary_color, b.primary_color, '#0F2747'),
  COALESCE(ct.accent_color, b.accent_color, '#0D9488'),
  COALESCE(ct.qr_size_mm, 26.00),
  COALESCE(ct.quiet_zone_modules, 4),
  COALESCE(ct.show_cut_lines, TRUE),
  COALESCE(ct.show_scissors_icon, TRUE),
  COALESCE(ct.print_note, 'Matte lamination recommended to reduce scanner glare. Keep white border intact.'),
  jsonb_build_object(
    'layout_style', COALESCE(ct.design_config->>'layout_style', 'CLASSIC_BANNER'),
    'header_title', COALESCE(ct.design_config->>'header_title', ''),
    'header_subtitle', 'STAFF / FACULTY ID CARD',
    'footer_text', 'OFFICIAL STAFF QR ID · ZERO PII',
    'card_bg_color', '#FFFFFF',
    'header_text_color', '#FFFFFF',
    'body_text_color', '#0F172A',
    'show_logo', TRUE,
    'photo_shape', 'ROUNDED',
    'qr_position', 'RIGHT',
    'academic_year', COALESCE(ct.design_config->>'academic_year', '2026-27'),
    'back_title', 'Emergency & Return Info',
    'campus_address', COALESCE(ct.design_config->>'campus_address', ''),
    'emergency_phone', COALESCE(ct.design_config->>'emergency_phone', ''),
    'back_instructions', 'If found, please return this Staff ID card to the campus office. Do not fold or scratch the QR code.'
  ),
  '{"columns":["unique_id","full_name","class_name","blood_group","phone","guardian_phone","photo_url"],"required_columns":["unique_id","full_name"],"include_sample_row":true}'::jsonb,
  FALSE
FROM institutions i
LEFT JOIN branding_configs b ON b.institution_id = i.id
LEFT JOIN card_templates ct ON ct.institution_id = i.id AND ct.card_category = 'STUDENT'
ON CONFLICT (tenant_id, institution_id, card_category) DO NOTHING;

-- Seed QR_ID (Temporary / Issued QR Pass) card template for every existing institution
INSERT INTO card_templates (
  tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
  include_back, show_fields, back_fields, primary_color, accent_color,
  qr_size_mm, quiet_zone_modules, show_cut_lines, show_scissors_icon, print_note,
  design_config, excel_config, is_default
)
SELECT
  i.tenant_id,
  i.id,
  'QR Pass Card',
  'QR_ID',
  'VERTICAL',
  'CR80',
  54.00,
  85.60,
  TRUE,
  '["pass_code","linked_person","issue_reason","valid_date","max_scans","qr"]'::jsonb,
  '["emergency_phone","instructions","print_note"]'::jsonb,
  COALESCE(ct.primary_color, b.primary_color, '#0F2747'),
  '#EA580C',
  28.00,
  4,
  TRUE,
  TRUE,
  'Temporary Level Q pass. Return to gate/office after use. Keep white QR border clean.',
  jsonb_build_object(
    'layout_style', 'CENTERED_CREST',
    'header_title', COALESCE(ct.design_config->>'header_title', ''),
    'header_subtitle', 'TEMPORARY QR PASS',
    'footer_text', 'RETURN TO OFFICE · EC LEVEL Q',
    'card_bg_color', '#FFFFFF',
    'header_text_color', '#FFFFFF',
    'body_text_color', '#0F172A',
    'show_logo', TRUE,
    'photo_shape', 'ROUNDED',
    'qr_position', 'BOTTOM',
    'academic_year', COALESCE(ct.design_config->>'academic_year', '2026-27'),
    'back_title', 'Pass Rules & Return',
    'campus_address', COALESCE(ct.design_config->>'campus_address', ''),
    'emergency_phone', COALESCE(ct.design_config->>'emergency_phone', ''),
    'back_instructions', 'Valid only on the printed date and up to the configured scan limit. Return to the main gate before leaving campus.'
  ),
  '{"columns":["unique_id","full_name","class_name","section","guardian_phone","photo_url"],"required_columns":["unique_id","full_name"],"include_sample_row":true}'::jsonb,
  FALSE
FROM institutions i
LEFT JOIN branding_configs b ON b.institution_id = i.id
LEFT JOIN card_templates ct ON ct.institution_id = i.id AND ct.card_category = 'STUDENT'
ON CONFLICT (tenant_id, institution_id, card_category) DO NOTHING;

-- Populate default excel_config on existing STUDENT rows where empty
UPDATE card_templates
SET excel_config = '{"columns":["unique_id","full_name","class_name","section","blood_group","guardian_name","guardian_phone","photo_url"],"required_columns":["unique_id","full_name"],"include_sample_row":true}'::jsonb
WHERE card_category = 'STUDENT' AND (excel_config IS NULL OR excel_config = '{}'::jsonb);
