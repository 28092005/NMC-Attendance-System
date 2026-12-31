import React from 'react';
import ScannerScreen from '../admin/scanner';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugKioskScanner() {
  return (
    <WorkspaceGuard>
      <ScannerScreen kioskOnly />
    </WorkspaceGuard>
  );
}
