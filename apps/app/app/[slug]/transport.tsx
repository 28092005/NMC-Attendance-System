import React from 'react';
import TransportScreen from '../admin/transport';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugTransport() {
  return (
    <WorkspaceGuard screenKey="transport.home">
      <TransportScreen />
    </WorkspaceGuard>
  );
}
