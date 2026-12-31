import React from 'react';
import RoutingScreen from '../admin/routing';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugRouting() {
  return (
    <WorkspaceGuard screenKey="admin.routing">
      <RoutingScreen />
    </WorkspaceGuard>
  );
}
