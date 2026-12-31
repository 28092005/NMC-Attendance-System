import React from 'react';
import PrincipalHomeScreen from '../admin/principal';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPrincipal() {
  return (
    <WorkspaceGuard screenKey="principal.home">
      <PrincipalHomeScreen />
    </WorkspaceGuard>
  );
}
