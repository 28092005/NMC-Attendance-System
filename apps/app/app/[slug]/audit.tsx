import React from 'react';
import TenantAuditScreen from '../admin/audit';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugAudit() {
  return (
    <WorkspaceGuard screenKey="admin.audit">
      <TenantAuditScreen />
    </WorkspaceGuard>
  );
}
