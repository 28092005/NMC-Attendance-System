import React from 'react';
import StaffAttendanceAndStudentLeaveScreen from '../admin/staff-attendance';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugTeacherFallback() {
  return (
    <WorkspaceGuard screenKey={['attendance.roll', 'teacher.home']}>
      <StaffAttendanceAndStudentLeaveScreen />
    </WorkspaceGuard>
  );
}
