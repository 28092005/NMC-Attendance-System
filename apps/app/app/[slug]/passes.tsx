import React from 'react';
import GatePassesScreen from '../admin/passes';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPasses() {
  return (
    <WorkspaceGuard screenKey="passes.manage">
      <GatePassesScreen />
    </WorkspaceGuard>
  );
}
