import React from 'react';
import StaffAttendanceAndStudentLeaveScreen from '../admin/staff-attendance';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPassesFallback() {
  return (
    <WorkspaceGuard screenKey={['attendance.roll', 'passes.manage']}>
      <StaffAttendanceAndStudentLeaveScreen />
    </WorkspaceGuard>
  );
}
