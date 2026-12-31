import React from 'react';
import WalletMessScreen from '../admin/wallet';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugWallet() {
  return (
    <WorkspaceGuard screenKey="wallet.manage">
      <WalletMessScreen />
    </WorkspaceGuard>
  );
}
