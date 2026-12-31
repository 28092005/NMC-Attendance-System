import React from 'react';
import StaffLeaveScreen from '../admin/leave';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugLeave() {
  return (
    <WorkspaceGuard screenKey="leave.manage">
      <StaffLeaveScreen />
    </WorkspaceGuard>
  );
}
