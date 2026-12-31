import React from 'react';
import PlansScreen from '../admin/plans';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPlans() {
  return (
    <WorkspaceGuard screenKey="admin.plans">
      <PlansScreen />
    </WorkspaceGuard>
  );
}
