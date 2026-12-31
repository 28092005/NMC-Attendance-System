import { useLocalSearchParams, usePathname, useRootNavigationState, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { isReservedSlug } from '@campus/shared';
import { apiRequest, ApiError } from '@/api/client';
import { Banner, Button, Card, LoadingView } from '@/components/ui';
import { resolveHomeRoute, useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

type GuardState =
  | { status: 'loading' }
  | { status: 'ok' }
  | { status: 'not_found'; message: string }
  | { status: 'forbidden'; message: string };

/**
 * Enforces workspace slug resolution, tenant membership, AND optional screen-level RBAC
 * before rendering any /:slug/* screen. Always verifies against the backend API.
 */
export function WorkspaceGuard({ children, screenKey }: { children: React.ReactNode; screenKey?: string | string[] }) {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const rootNavState = useRootNavigationState();
  const { user, hydrated, tenant, hasScreen } = useAuth();
  const { theme } = useTheme();
  const [state, setState] = useState<GuardState>({ status: 'loading' });

  const cleanSlug = String(slug ?? '').trim().toLowerCase();
  const navReady = Boolean(rootNavState?.key);

  useEffect(() => {
    if (!navReady || !hydrated) return;
    if (!cleanSlug || isReservedSlug(cleanSlug)) {
      setState({ status: 'not_found', message: `Page or workspace "/${cleanSlug}" was not found.` });
      return;
    }
    if (!user) {
      router.replace('/login' as any);
      return;
    }
    if (user.mustChangePassword) {
      router.replace('/change-password?reason=first_login' as any);
      return;
    }

    let cancelled = false;
    setState({ status: 'loading' });
    apiRequest<{ tenant: { id: string; slug: string }; redirectToSlug: string | null }>(
      `/api/v1/workspaces/${encodeURIComponent(cleanSlug)}`
    )
      .then((res) => {
        if (cancelled) return;
        if (res.redirectToSlug && res.redirectToSlug !== cleanSlug) {
          const nextPath = pathname.replace(new RegExp(`^/${cleanSlug}(?=/|$)`), `/${res.redirectToSlug}`);
          router.replace(nextPath as any);
          return;
        }
        if (screenKey && user && !user.isSuperAdmin && !user.isTenantAdmin) {
          const keys = Array.isArray(screenKey) ? screenKey : [screenKey];
          if (!keys.some((k) => hasScreen(k))) {
            setState({
              status: 'forbidden',
              message: `Your role does not have access to this screen (${keys.join(', ')}). Contact your Organization Admin.`
            });
            return;
          }
        }
        setState({ status: 'ok' });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 403) {
          setState({ status: 'forbidden', message: err.message });
        } else if (err instanceof ApiError && err.status === 401) {
          router.replace('/login' as any);
        } else {
          setState({ status: 'not_found', message: err?.message ?? `Workspace "${cleanSlug}" was not found.` });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [cleanSlug, user?.id, hydrated, navReady]);

  if (state.status === 'loading') {
    return <LoadingView label={`Resolving workspace "${cleanSlug}"...`} />;
  }

  if (state.status === 'not_found') {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: theme.surface }}>
        <Card style={{ maxWidth: 460, width: '100%' }}>
          <Text style={{ fontSize: 28, fontWeight: '800', color: theme.primary }}>404</Text>
          <Text style={{ fontSize: 18, fontWeight: '800', color: theme.text, marginTop: 4 }}>Workspace Not Found</Text>
          <View style={{ marginTop: 12 }}>
            <Banner tone="warning" message={state.message} />
          </View>
          <Button
            label={tenant?.slug ? `Go to ${tenant.slug}` : 'Back to Sign In'}
            variant="accent"
            onPress={() => router.replace((tenant?.slug ? `/${tenant.slug}/dashboard` : '/login') as any)}
          />
        </Card>
      </View>
    );
  }

  if (state.status === 'forbidden') {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: theme.surface }}>
        <Card style={{ maxWidth: 460, width: '100%' }}>
          <Text style={{ fontSize: 28, fontWeight: '800', color: theme.danger }}>403</Text>
          <Text style={{ fontSize: 18, fontWeight: '800', color: theme.text, marginTop: 4 }}>Access Denied</Text>
          <View style={{ marginTop: 12 }}>
            <Banner tone="error" message={state.message} />
          </View>
          <Button
            label={user ? 'Go to My Home Dashboard' : 'Back to Sign In'}
            variant="primary"
            onPress={() => router.replace((user ? resolveHomeRoute(user, tenant?.slug) : '/login') as any)}
          />
        </Card>
      </View>
    );
  }

  return <>{children}</>;
}
