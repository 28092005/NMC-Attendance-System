-- 037: Dedicated Admissions/Pass/Leave View permissions & strip accidental attendance.unlock from Teacher roles

INSERT INTO permissions (module, action, description) VALUES
  ('admissions', 'read', 'View student & staff admissions directory and form preview'),
  ('admissions', 'create', 'Admit new students or faculty/staff manually or via import'),
  ('admissions', 'edit', 'Configure admission form columns, ID prefixes, and Excel templates'),
  ('admissions', 'delete', 'Archive or remove admission entries'),
  ('passes', 'read', 'View gate pass requests and approval status'),
  ('leave', 'read', 'View leave requests and substitute schedule')
ON CONFLICT (module, action) DO NOTHING;

-- Grant admissions.* to ADMIN / PRINCIPAL / CLERK roles that already had users.manage / cards.issue
INSERT INTO role_permissions (tenant_id, role_id, permission_id)
SELECT DISTINCT rp.tenant_id, rp.role_id, p_new.id
FROM role_permissions rp
JOIN roles r ON r.id = rp.role_id
JOIN permissions p_old ON p_old.id = rp.permission_id
CROSS JOIN permissions p_new
WHERE p_new.module = 'admissions'
  AND upper(r.code) ~ '(ADMIN|PRINCIPAL|CLERK)'
  AND (p_old.module || '.' || p_old.action) IN ('users.manage', 'cards.issue')
ON CONFLICT DO NOTHING;

-- Strip attendance.unlock from non-Principal/non-Admin teacher roles where old Role Builder UI accidentally bundled it with Edit Roll
DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND p.module = 'attendance'
  AND p.action = 'unlock'
  AND upper(r.code) !~ '(PRINCIPAL|ADMIN|VICE_PRINCIPAL|HEAD)';
