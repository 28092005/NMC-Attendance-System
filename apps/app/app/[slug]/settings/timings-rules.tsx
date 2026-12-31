import React from 'react';
import TimingsRulesScreen from '../../admin/settings/timings-rules';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugTimingsRules() {
  return (
    <WorkspaceGuard>
      <TimingsRulesScreen />
    </WorkspaceGuard>
  );
}
