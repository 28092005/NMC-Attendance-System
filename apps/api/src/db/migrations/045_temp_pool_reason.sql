-- Add required reason tracking to Reusable Temporary ID Pool & Audit Logs
ALTER TABLE temp_id_pool ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE temp_id_audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;
