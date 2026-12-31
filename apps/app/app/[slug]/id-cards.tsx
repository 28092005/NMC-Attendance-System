import React from 'react';
import IdCardsScreen from '../admin/id-cards';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugIdCards() {
  return (
    <WorkspaceGuard>
      <IdCardsScreen />
    </WorkspaceGuard>
  );
}
