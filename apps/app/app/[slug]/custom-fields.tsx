import React from 'react';
import CustomFieldsScreen from '../admin/custom-fields';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugCustomFields() {
  return (
    <WorkspaceGuard screenKey="admin.custom_fields">
      <CustomFieldsScreen />
    </WorkspaceGuard>
  );
}
