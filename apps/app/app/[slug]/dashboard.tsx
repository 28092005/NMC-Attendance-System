import React from 'react';
import AdminDashboardScreen from '../admin/dashboard';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugDashboard() {
  return (
    <WorkspaceGuard>
      <AdminDashboardScreen />
    </WorkspaceGuard>
  );
}
