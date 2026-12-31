import React from 'react';
import ParentStudentPortalScreen from '../admin/parent';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugParent() {
  return (
    <WorkspaceGuard screenKey="parent.home">
      <ParentStudentPortalScreen />
    </WorkspaceGuard>
  );
}
