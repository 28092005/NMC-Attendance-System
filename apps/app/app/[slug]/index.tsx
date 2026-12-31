import { Redirect, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { isReservedSlug } from '@campus/shared';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function WorkspaceIndex() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const clean = String(slug ?? '').trim().toLowerCase();
  if (clean && !isReservedSlug(clean)) {
    return (
      <WorkspaceGuard>
        <Redirect href={`/${clean}/dashboard` as any} />
      </WorkspaceGuard>
    );
  }
  return <WorkspaceGuard>{null}</WorkspaceGuard>;
}
