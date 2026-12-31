import React from 'react';
import UsersScreen from '../admin/users';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugUsers() {
  return (
    <WorkspaceGuard screenKey="admin.users">
      <UsersScreen />
    </WorkspaceGuard>
  );
}
