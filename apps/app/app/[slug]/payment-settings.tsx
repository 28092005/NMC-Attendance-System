import React from 'react';
import AdminPaymentAndEmailSettingsScreen from '../admin/payment-settings';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugPaymentSettings() {
  return (
    <WorkspaceGuard screenKey="admin.settings.timings_rules">
      <AdminPaymentAndEmailSettingsScreen />
    </WorkspaceGuard>
  );
}
