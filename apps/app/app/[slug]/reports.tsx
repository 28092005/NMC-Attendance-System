import React from 'react';
import ReportsNoticesScreen from '../admin/reports';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugReports() {
  return (
    <WorkspaceGuard screenKey="reports.hub">
      <ReportsNoticesScreen />
    </WorkspaceGuard>
  );
}
