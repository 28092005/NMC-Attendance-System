import React from 'react';
import StaffAttendanceAndStudentLeaveScreen from '../admin/staff-attendance';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPrincipalFallback() {
  return (
    <WorkspaceGuard screenKey={['attendance.roll', 'principal.home']}>
      <StaffAttendanceAndStudentLeaveScreen />
    </WorkspaceGuard>
  );
}
