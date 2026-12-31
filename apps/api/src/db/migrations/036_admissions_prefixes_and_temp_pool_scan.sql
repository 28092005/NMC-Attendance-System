-- 036: Admin-configured ID prefixes, strict unique SRN/Roll No, and pooled Temp ID scan linkage

ALTER TABLE admission_form_configs
  ADD COLUMN IF NOT EXISTS student_id_prefix TEXT NOT NULL DEFAULT 'SRN2026',
  ADD COLUMN IF NOT EXISTS staff_id_prefix TEXT NOT NULL DEFAULT 'EMP2026';

-- Guarantee case-insensitive unique SRN / Staff ID per unit, and unique active student Roll No per class+section
CREATE UNIQUE INDEX IF NOT EXISTS uq_people_unique_id_ci
  ON people (tenant_id, institution_id, lower(unique_id));

CREATE UNIQUE INDEX IF NOT EXISTS uq_people_student_roll_no
  ON people (tenant_id, institution_id, lower(COALESCE(class_name, '')), lower(COALESCE(section, '')), lower(roll_no))
  WHERE person_type = 'STUDENT' AND is_active = TRUE AND COALESCE(roll_no, '') <> '';

-- Track Guard role at Temp Pool allocation & enable full scan/cooldown tracking on pooled Temp IDs
ALTER TABLE temp_id_pool
  ADD COLUMN IF NOT EXISTS allocated_by_role TEXT;

ALTER TABLE scan_events
  ADD COLUMN IF NOT EXISTS temp_pool_id UUID REFERENCES temp_id_pool(id) ON DELETE SET NULL;

ALTER TABLE qr_scan_blocks
  ADD COLUMN IF NOT EXISTS temp_pool_id UUID REFERENCES temp_id_pool(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_scan_events_temp_pool
  ON scan_events (tenant_id, temp_pool_id, scan_mode, scan_date)
  WHERE temp_pool_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qr_scan_blocks_temp_pool
  ON qr_scan_blocks (tenant_id, institution_id, temp_pool_id, gate_name, scan_mode)
  WHERE temp_pool_id IS NOT NULL;
