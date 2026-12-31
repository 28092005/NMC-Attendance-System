import React from 'react';
import InstitutionsScreen from '../admin/institutions';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugInstitutions() {
  return (
    <WorkspaceGuard screenKey="admin.institutions">
      <InstitutionsScreen />
    </WorkspaceGuard>
  );
}
