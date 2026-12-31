-- 016_card_template_design_config.sql
-- Adds configurable visual design JSONB to card_templates so Admins can customize
-- layout style, header/footer text, colours, photo shape, QR position, logo toggle,
-- academic year, and full back-side content — reflected identically in live preview & A4 print PDF.

ALTER TABLE card_templates
  ADD COLUMN IF NOT EXISTS design_config JSONB NOT NULL DEFAULT '{
    "layout_style": "MODERN_SPLIT",
    "header_title": "",
    "header_subtitle": "STUDENT IDENTITY CARD",
    "footer_text": "OFFICIAL SMART QR ID · ZERO PII",
    "card_bg_color": "#FFFFFF",
    "header_text_color": "#FFFFFF",
    "body_text_color": "#0F172A",
    "show_logo": true,
    "photo_shape": "ROUNDED",
    "qr_position": "RIGHT",
    "academic_year": "2026-27",
    "back_title": "Emergency & Return Info",
    "campus_address": "",
    "emergency_phone": "",
    "back_instructions": "If found, please return this ID card to the campus office. Do not fold or scratch the QR code."
  }'::jsonb;
