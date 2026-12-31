import React from 'react';
import BroadcastNotificationsInboxScreen from '../admin/notifications';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugNotifications() {
  return (
    <WorkspaceGuard>
      <BroadcastNotificationsInboxScreen />
    </WorkspaceGuard>
  );
}
