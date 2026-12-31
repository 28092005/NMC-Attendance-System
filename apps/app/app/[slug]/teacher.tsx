import React from 'react';
import TeacherHomeScreen from '../admin/teacher';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugTeacher() {
  return (
    <WorkspaceGuard screenKey={['teacher.home', 'attendance.roll']}>
      <TeacherHomeScreen />
    </WorkspaceGuard>
  );
}
