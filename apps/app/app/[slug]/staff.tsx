import React from 'react';
import StaffListScreen from '../admin/staff';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugStaffList() {
  return (
    <WorkspaceGuard screenKey={['staff.list', 'admin.users', 'admin.admissions']}>
      <StaffListScreen />
    </WorkspaceGuard>
  );
}
