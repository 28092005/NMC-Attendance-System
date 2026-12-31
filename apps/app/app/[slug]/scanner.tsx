import React from 'react';
import ScannerScreen from '../admin/scanner';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugScanner() {
  return (
    <WorkspaceGuard>
      <ScannerScreen />
    </WorkspaceGuard>
  );
}
