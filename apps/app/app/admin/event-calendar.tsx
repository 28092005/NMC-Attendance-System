import { useRootNavigationState, useRouter } from 'expo-router';
import React, { useEffect } from 'react';
import { AppShell } from '@/components/AppShell';
import { LoadingView } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';

export default function EventCalendarRedirectScreen() {
  const router = useRouter();
  const rootNavState = useRootNavigationState();
  const { tenant } = useAuth();
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';

  useEffect(() => {
    if (!rootNavState?.key) return;
    const t = setTimeout(() => {
      router.replace(`${base}/settings/timings-rules?tab=calendar` as any);
    }, 0);
    return () => clearTimeout(t);
  }, [rootNavState?.key, base, router]);

  return (
    <AppShell title="Events & Timings" subtitle="Redirecting to unified Events & Timings page...">
      <LoadingView label="Opening unified Events & Timings..." />
    </AppShell>
  );
}
