import { useLocalSearchParams, useRootNavigationState, useRouter } from 'expo-router';
import React, { useEffect } from 'react';
import { LoadingView } from '@/components/ui';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugEventCalendarRedirect() {
  const router = useRouter();
  const rootNavState = useRootNavigationState();
  const { slug } = useLocalSearchParams<{ slug: string }>();

  useEffect(() => {
    if (!rootNavState?.key || !slug) return;
    const t = setTimeout(() => {
      router.replace(`/${slug}/settings/timings-rules?tab=calendar` as any);
    }, 0);
    return () => clearTimeout(t);
  }, [rootNavState?.key, slug, router]);

  return (
    <WorkspaceGuard>
      <LoadingView label="Opening unified Events & Timings..." />
    </WorkspaceGuard>
  );
}
