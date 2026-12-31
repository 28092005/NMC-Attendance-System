import React from 'react';
import RolesScreen from '../admin/roles';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugRoles() {
  return (
    <WorkspaceGuard screenKey="admin.roles">
      <RolesScreen />
    </WorkspaceGuard>
  );
}
