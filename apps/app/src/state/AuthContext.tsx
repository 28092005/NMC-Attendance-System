import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { API_BASE_URL, apiRequest, CLIENT_PLATFORM, registerTenantBlockedHandler, registerTokenUpdater, setAuthTokens, WS_BASE_URL } from '@/api/client';
import { useTheme } from '@/theme/ThemeContext';

export interface SessionUser {
  id: string;
  fullName: string;
  username?: string;
  email?: string | null;
  actorType: 'SUPER_ADMIN' | 'USER';
  isSuperAdmin: boolean;
  isTenantAdmin: boolean;
  isUnitAdmin?: boolean;
  tenantId: string | null;
  mustChangePassword?: boolean;
  linkedPersonId?: string | null;
  institutionId?: string | null;
  allowedInstitutionIds?: string[] | null;
  teacherScope?: 'ALL_CLASSES' | 'CLASS_TEACHER' | 'NON_CLASS_VIEW_ALL';
  assignedClasses?: string[];
  viewClasses?: string[];
  activeSubClasses?: string[];
  roleCodes?: string[];
  defaultScreen?: string | null;
  permissions: string[];
  allowedScreens: string[];
}

export const SCREEN_KEY_TO_PATH: Record<string, string> = {
  'admin.dashboard': 'dashboard',
  'staff.list': 'staff',
  'principal.home': 'staff-attendance',
  'teacher.home': 'staff-attendance',
  'admin.settings.timings_rules': 'settings/timings-rules',
  'admin.settings.events': 'settings/timings-rules',
  'admin.institutions': 'institutions',
  'admin.branding': 'branding',
  'admin.roles': 'roles',
  'admin.users': 'users',
  'admin.admissions': 'admissions',
  'admin.routing': 'routing',
  'admin.custom_fields': 'custom-fields',
  'admin.plans': 'plans',
  'admin.audit': 'audit',
  'scanner.main': 'scanner',
  'cards.designer': 'id-cards',
  'passes.manage': 'staff-attendance',
  'attendance.roll': 'staff-attendance',
  'leave.manage': 'leave',
  'wallet.manage': 'wallet',
  'transport.home': 'transport',
  'reports.hub': 'reports',
  'parent.home': 'parent'
};

export function resolveHomeRoute(user: SessionUser, slug?: string | null): string {
  if (user.isSuperAdmin) return '/super/tenants';
  const base = slug ? `/${slug}` : '/admin';
  if (user.isTenantAdmin || user.isUnitAdmin || user.allowedScreens.includes('*')) return `${base}/dashboard`;
  if (user.defaultScreen && SCREEN_KEY_TO_PATH[user.defaultScreen]) {
    return `${base}/${SCREEN_KEY_TO_PATH[user.defaultScreen]}`;
  }
  const priority = [
    'attendance.roll',
    'staff.list',
    'leave.manage',
    'scanner.main',
    'wallet.manage',
    'transport.home',
    'reports.hub',
    'parent.home',
    'passes.manage',
    'admin.dashboard'
  ];
  for (const key of priority) {
    if (user.allowedScreens.includes(key) && SCREEN_KEY_TO_PATH[key]) {
      return `${base}/${SCREEN_KEY_TO_PATH[key]}`;
    }
  }
  return `${base}/dashboard`;
}

export interface InstitutionSummary {
  id: string;
  code: string;
  name: string;
  unit_type: string;
  branding?: {
    primary_color?: string;
    accent_color?: string;
    surface_color?: string;
    text_color?: string;
    logo_object_key?: string | null;
    favicon_object_key?: string | null;
  };
}

interface AuthContextValue {
  user: SessionUser | null;
  hydrated: boolean;
  tenant: {
    id: string;
    slug: string;
    display_name: string;
    short_name?: string | null;
    tagline?: string | null;
    status: string;
  } | null;
  accessToken: string | null;
  institutions: InstitutionSummary[];
  activeInstitution: InstitutionSummary | null;
  wsConnected: boolean;
  lastSettingsSyncAt: string | null;
  lastWsEvent: { type: string; payload: any; timestamp: string } | null;
  login: (params: {
    tenantSlug?: string;
    identifier: string;
    password: string;
    accessCode?: string;
    loginAsSuperAdmin?: boolean;
  }) => Promise<{
    user: SessionUser;
    tenant: {
      id: string;
      slug: string;
      display_name: string;
      short_name?: string | null;
      tagline?: string | null;
      status: string;
    } | null;
  }>;
  logout: () => Promise<void>;
  setActiveInstitution: (inst: InstitutionSummary) => void;
  refreshInstitutions: () => Promise<void>;
  markSettingsSynced: () => void;
  hasPermission: (key: string) => boolean;
  hasScreen: (key: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const STORAGE_KEY = 'campus_attendance_session_v1';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { applyBranding, resetBranding } = useTheme();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [hydrated, setHydrated] = useState(Platform.OS !== 'web');
  const [tenant, setTenant] = useState<AuthContextValue['tenant']>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [institutions, setInstitutions] = useState<InstitutionSummary[]>([]);
  const [activeInstitution, setActiveInstitutionState] = useState<InstitutionSummary | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [lastSettingsSyncAt, setLastSettingsSyncAt] = useState<string | null>(null);
  const [lastWsEvent, setLastWsEvent] = useState<AuthContextValue['lastWsEvent']>(null);

  const persist = useCallback((u: SessionUser | null, t: AuthContextValue['tenant'], a: string | null, r: string | null) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      if (u && a) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ user: u, tenant: t, accessToken: a, refreshToken: r }));
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    }
  }, []);

  useEffect(() => {
    registerTokenUpdater((a, r) => {
      setAccessToken(a);
      setRefreshToken(r);
      setUser((cur) => {
        if (cur) persist(cur, tenant, a, r);
        return cur;
      });
    });
    registerTenantBlockedHandler(() => {
      setAuthTokens(null, null);
      setAccessToken(null);
      setRefreshToken(null);
      setUser(null);
      setTenant(null);
      setInstitutions([]);
      setActiveInstitutionState(null);
      persist(null, null, null, null);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && !window.location.pathname.includes('/login')) {
        window.location.replace('/login?blocked=hold');
      }
    });
  }, [persist, tenant]);

  // Restore session on web reload
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed.accessToken && parsed.user) {
            setAuthTokens(parsed.accessToken, parsed.refreshToken);
            setAccessToken(parsed.accessToken);
            setRefreshToken(parsed.refreshToken);
            setUser(parsed.user);
            setTenant(parsed.tenant ?? null);
          }
        }
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
      } finally {
        setHydrated(true);
      }
    } else {
      setHydrated(true);
    }
  }, []);

  const userIdRef = user?.id ?? null;
  const isSuperAdminRef = user?.isSuperAdmin ?? false;

  const refreshInstitutions = useCallback(async () => {
    if (!userIdRef || isSuperAdminRef) return;
    try {
      const res = await apiRequest<{ items: InstitutionSummary[] }>('/api/v1/institutions');
      setInstitutions(res.items);
      if (res.items.length > 0) {
        let chosen: InstitutionSummary = res.items[0];
        setActiveInstitutionState((prev) => {
          chosen = prev ? res.items.find((i) => i.id === prev.id) ?? res.items[0] : res.items[0];
          return chosen;
        });
        if (chosen.branding) {
          applyBranding(chosen.branding);
        }
      }
    } catch {
      // ignore if user lacks institutions.read
    }
  }, [userIdRef, isSuperAdminRef, applyBranding]);

  const hasToken = Boolean(accessToken);

  // Fetch institutions ONCE per login session / user change (not on token refresh or branding change)
  useEffect(() => {
    if (userIdRef && !isSuperAdminRef && hasToken) {
      void refreshInstitutions();
    }
  }, [userIdRef, isSuperAdminRef, hasToken, refreshInstitutions]);

  // Reflect uploaded organization favicon & title on browser tab automatically
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    if (isSuperAdminRef) {
      document.title = 'Smart QR — Super Admin Console';
      return;
    }
    const orgLabel = activeInstitution?.name || tenant?.display_name;
    if (orgLabel) {
      document.title = `${orgLabel} — Smart QR Attendance`;
    }
    const favKey = activeInstitution?.branding?.favicon_object_key;
    if (favKey) {
      let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.href = `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(favKey)}`;
    }
  }, [isSuperAdminRef, activeInstitution?.name, activeInstitution?.branding?.favicon_object_key, tenant?.display_name]);

  // Live WebSocket connection for instant settings.updated, alerts, remote unlock
  useEffect(() => {
    if (!accessToken || typeof WebSocket === 'undefined') return;
    const ws = new WebSocket(`${WS_BASE_URL}?token=${encodeURIComponent(accessToken)}`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onerror = () => setWsConnected(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'settings.updated') {
          setLastSettingsSyncAt(new Date().toISOString());
        }
        setLastWsEvent(msg);
      } catch {
        // ignore non-JSON frames
      }
    };
    return () => {
      ws.close();
    };
  }, [accessToken]);

  const login: AuthContextValue['login'] = async (params) => {
    const data = await apiRequest<any>('/api/v1/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({
        tenantSlug: params.tenantSlug,
        identifier: params.identifier,
        password: params.password,
        accessCode: params.accessCode,
        loginAsSuperAdmin: Boolean(params.loginAsSuperAdmin),
        platform: CLIENT_PLATFORM
      })
    });
    setAuthTokens(data.accessToken, data.refreshToken);
    setAccessToken(data.accessToken);
    setRefreshToken(data.refreshToken);
    setUser(data.user);
    setTenant(data.tenant ?? null);
    persist(data.user, data.tenant ?? null, data.accessToken, data.refreshToken);
    return { user: data.user as SessionUser, tenant: data.tenant ?? null };
  };

  const logout = async () => {
    try {
      if (refreshToken) {
        await apiRequest('/api/v1/auth/logout', {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({ refreshToken })
        });
      }
    } catch {
      // ignore network error on logout
    }
    setAuthTokens(null, null);
    setAccessToken(null);
    setRefreshToken(null);
    setUser(null);
    setTenant(null);
    setInstitutions([]);
    setActiveInstitutionState(null);
    resetBranding();
    persist(null, null, null, null);
  };

  const setActiveInstitution = (inst: InstitutionSummary) => {
    setActiveInstitutionState(inst);
    if (inst.branding) applyBranding(inst.branding);
  };

  const hasPermission = (key: string) => {
    if (!user) return false;
    if (user.isSuperAdmin || user.isTenantAdmin || user.permissions.includes('*')) return true;
    return user.permissions.includes(key);
  };

  const hasScreen = (key: string) => {
    if (!user) return false;
    if (user.isSuperAdmin || user.isTenantAdmin || user.allowedScreens.includes('*')) return true;
    return user.allowedScreens.includes(key);
  };

  const markSettingsSynced = useCallback(() => {
    setLastSettingsSyncAt(new Date().toISOString());
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        hydrated,
        tenant,
        accessToken,
        institutions,
        activeInstitution,
        wsConnected,
        lastSettingsSyncAt,
        lastWsEvent,
        login,
        logout,
        setActiveInstitution,
        refreshInstitutions,
        markSettingsSynced,
        hasPermission,
        hasScreen
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
