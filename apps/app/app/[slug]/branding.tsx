import React from 'react';
import BrandingScreen from '../admin/branding';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugBranding() {
  return (
    <WorkspaceGuard screenKey="admin.branding">
      <BrandingScreen />
    </WorkspaceGuard>
  );
}
