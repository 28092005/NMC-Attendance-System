import { usePathname, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { Badge } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

interface NavItemDef {
  label: string;
  href: string;
  icon?: string;
  screenKeys?: string[];
  moduleKey?: string;
  children?: NavItemDef[];
}

const buildTenantNav = (slug: string | null): NavItemDef[] => {
  const base = slug ? `/${slug}` : '/admin';
  return [
    { label: 'Dashboard', href: `${base}/dashboard`, icon: '🏠', screenKeys: ['admin.dashboard'], moduleKey: 'dashboard' },
    {
      label: 'Staff',
      href: `${base}/staff`,
      icon: '👩‍🏫',
      children: [
        { label: 'Staff List', href: `${base}/staff`, icon: '👨‍🏫', screenKeys: ['staff.list', 'admin.users', 'admin.admissions'], moduleKey: 'attendance' },
        { label: 'Leave & Substitution', href: `${base}/leave`, icon: '🗓', screenKeys: ['leave.manage'], moduleKey: 'passes' },
        { label: 'Attendance & Student Leave', href: `${base}/staff-attendance`, icon: '📋', screenKeys: ['attendance.roll', 'teacher.home', 'principal.home'], moduleKey: 'attendance' }
      ]
    },
    { label: 'Student Admissions', href: `${base}/admissions`, icon: '🎓', screenKeys: ['admin.admissions', 'admin.users'], moduleKey: 'attendance' },
    { label: 'Gate Passes', href: `${base}/passes`, icon: '🎫', screenKeys: ['passes.manage'], moduleKey: 'passes' },
    { label: 'm-Wallet & Mess', href: `${base}/wallet`, icon: '🍽', screenKeys: ['wallet.manage'], moduleKey: 'mess_canteen' },
    { label: 'Bus & Transport', href: `${base}/transport`, icon: '🚌', screenKeys: ['transport.home'], moduleKey: 'transport' },
    { label: 'Reports & Notices', href: `${base}/reports`, icon: '📊', screenKeys: ['reports.hub'], moduleKey: 'reports' },
    { label: 'Inbox / Alerts', href: `${base}/notifications`, icon: '🔔' }, // Visible to ALL authenticated roles
    { label: 'Parent / Student', href: `${base}/parent`, icon: '👨‍👩‍👧', screenKeys: ['parent.home'] },
    { label: 'QR Scanner', href: `${base}/scanner`, icon: '📷', screenKeys: ['scanner.main'], moduleKey: 'scanner' },
    { label: 'ID Cards & QR', href: `${base}/id-cards`, icon: '🪪', screenKeys: ['cards.designer'], moduleKey: 'scanner' },
    { label: 'Timings & Rules', href: `${base}/settings/timings-rules`, icon: '⏰', screenKeys: ['admin.settings.timings_rules'], moduleKey: 'timings_rules' },
    { label: 'Payment & Email Setup', href: `${base}/payment-settings`, icon: '🏦', screenKeys: ['admin.settings.payment'], moduleKey: 'payment_settings' },
    { label: 'Event Calendar', href: `${base}/event-calendar`, icon: '📅', screenKeys: ['admin.settings.events', 'admin.settings.timings_rules'], moduleKey: 'timings_rules' },
    { label: 'Institutions / Units', href: `${base}/institutions`, icon: '🏫', screenKeys: ['admin.institutions'], moduleKey: 'institutions' },
    { label: 'Branding & Preview', href: `${base}/branding`, icon: '🎨', screenKeys: ['admin.branding'], moduleKey: 'branding' },
    { label: 'Role Builder', href: `${base}/roles`, icon: '🛡', screenKeys: ['admin.roles'], moduleKey: 'roles' },
    { label: 'Users & Resets', href: `${base}/users`, icon: '👥', screenKeys: ['admin.users'], moduleKey: 'users' },
    { label: 'Approval & Alerts', href: `${base}/routing`, icon: '🔔', screenKeys: ['admin.routing'], moduleKey: 'routing' },
    { label: 'Custom Fields & DPDP', href: `${base}/custom-fields`, icon: '📝', screenKeys: ['admin.custom_fields'], moduleKey: 'custom_fields' },
    { label: 'Plans & Billing', href: `${base}/plans`, icon: '💳', screenKeys: ['admin.plans'], moduleKey: 'plans' },
    { label: 'Audit Logs', href: `${base}/audit`, icon: '📋', screenKeys: ['admin.audit'], moduleKey: 'audit' }
  ];
};

const SUPER_NAV: NavItemDef[] = [
  { label: 'Organizations', href: '/super/tenants' },
  { label: 'Enquiries & Demos', href: '/super/enquiries' },
  { label: 'Plans & Packages', href: '/super/plans' },
  { label: 'Enquiry Form Fields', href: '/super/enquiry-fields' },
  { label: 'Org Fields', href: '/super/field-rules' },
  { label: 'Site Contact Details', href: '/super/site-settings' },
  { label: 'Notification Channels', href: '/super/notification-channels' },
  { label: 'Payment Settings', href: '/super/payment-settings' },
  { label: 'Platform Owner', href: '/super/owners' },
  { label: 'Global Audit Logs', href: '/super/audit' }
];

export function AppShell({
  title,
  subtitle,
  headerRight,
  stickySubHeader,
  scrollRef,
  children
}: {
  title: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  stickySubHeader?: React.ReactNode;
  scrollRef?: React.RefObject<ScrollView>;
  children: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const isWide = width >= 920;
  const isPhone = width < 768;
  const pathname = usePathname();
  const router = useRouter();
  const { user, tenant, institutions, activeInstitution, setActiveInstitution, wsConnected, lastSettingsSyncAt, lastWsEvent, logout, hasScreen } =
    useAuth();
  const { theme } = useTheme();
  const [moduleSearch, setModuleSearch] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const [bellItems, setBellItems] = useState<any[]>([]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Staff: true });

  const loadBellInbox = async () => {
    if (!user || user.isSuperAdmin) return;
    const qs = activeInstitution ? `?institutionId=${encodeURIComponent(activeInstitution.id)}` : '';
    try {
      const res = await apiRequest<{ unreadCount: number; items?: any[] }>(`/api/v1/inbox${qs}`);
      setUnreadCount(Number(res.unreadCount ?? 0));
      setBellItems((res.items ?? []).slice(0, 8));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadBellInbox();
  }, [user?.id, activeInstitution?.id, pathname, lastWsEvent?.timestamp]);

  const handleBellPress = () => {
    if (pathname.endsWith('/notifications')) {
      setBellOpen(false);
      router.back();
      return;
    }
    const next = !bellOpen;
    setBellOpen(next);
    if (next) void loadBellInbox();
  };

  const markBellRead = async (noticeId: string) => {
    try {
      await apiRequest(`/api/v1/inbox/${noticeId}/read`, { method: 'POST', body: '{}' });
      setBellItems((cur) => cur.map((n) => (n.id === noticeId ? { ...n, is_read: true } : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // ignore
    }
  };

  const enabledTenantPages: string[] | null = Array.isArray((tenant as any)?.enabled_modules?.pages)
    ? (tenant as any).enabled_modules.pages
    : null;

  const canSeeNav = (item: NavItemDef) => {
    if (user?.isSuperAdmin) return true;
    // Unit Admins get full unit-level dashboard/edit navigation EXCEPT org-wide Unit creation & Plan billing
    if (user?.isUnitAdmin && (item.moduleKey === 'institutions' || item.moduleKey === 'plans')) {
      return item.moduleKey === 'institutions' ? hasScreen('admin.institutions') : hasScreen('admin.plans');
    }
    // Always keep Dashboard, Plans & Billing, and Payment & Email Setup visible for Org Admin so they can manage upgrades/settings
    const isAdminCore = item.moduleKey === 'dashboard' || item.moduleKey === 'plans' || item.moduleKey === 'payment_settings';
    if (enabledTenantPages && item.moduleKey && !isAdminCore) {
      if (!enabledTenantPages.includes(item.moduleKey)) return false;
    }
    if (user?.isTenantAdmin || user?.isUnitAdmin) return true;
    if (!item.screenKeys || item.screenKeys.length === 0) return true;
    return item.screenKeys.some((k) => hasScreen(k));
  };

  const filterNavList = (list: NavItemDef[]): NavItemDef[] => {
    const out: NavItemDef[] = [];
    for (const item of list) {
      if (item.children && item.children.length > 0) {
        const visibleKids = item.children.filter(canSeeNav);
        if (visibleKids.length > 0) {
          out.push({ ...item, children: visibleKids });
        }
      } else if (canSeeNav(item)) {
        out.push(item);
      }
    }
    return out;
  };

  const allNav = user?.isSuperAdmin ? SUPER_NAV : filterNavList(buildTenantNav(tenant?.slug ?? null));
  const flatLeafNav: NavItemDef[] = allNav.flatMap((i) => (i.children && i.children.length > 0 ? i.children : [i]));
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';
  const primaryMobileNav = user?.isSuperAdmin
    ? [
        { label: 'Orgs', icon: '🏢', href: '/super/tenants' },
        { label: 'Leads', icon: '📥', href: '/super/enquiries' },
        { label: 'Plans', icon: '💳', href: '/super/plans' },
        { label: 'Audit', icon: '📋', href: '/super/audit' }
      ]
    : (user?.isTenantAdmin || user?.isUnitAdmin)
      ? [
          { label: 'Home', icon: '🏠', href: `${base}/dashboard` },
          { label: 'Staff', icon: '👩‍🏫', href: `${base}/staff` },
          { label: 'Attendance', icon: '📋', href: `${base}/staff-attendance` },
          { label: 'Scanner', icon: '📷', href: `${base}/scanner` }
        ]
      : flatLeafNav.slice(0, 4).map((i) => ({ label: i.label.split(' ')[0], icon: i.icon ?? '•', href: i.href }));
  const mobileNavigate = (href: string) => {
    setMoreOpen(false);
    router.push(href as any);
  };
  const qNav = moduleSearch.trim().toLowerCase();
  const navItems: NavItemDef[] = qNav
    ? flatLeafNav.filter((i) => i.label.toLowerCase().includes(qNav))
    : allNav;

  const syncLabel = lastSettingsSyncAt
    ? isWide
      ? `Settings synced ${new Date(lastSettingsSyncAt).toLocaleTimeString()}`
      : `Synced ${new Date(lastSettingsSyncAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : isWide
      ? 'Settings sync pending'
      : 'Sync pending';

  const logoKey = !user?.isSuperAdmin ? activeInstitution?.branding?.logo_object_key : null;
  const logoUrl = logoKey ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(logoKey)}` : null;

  return (
    <View style={[styles.root, { backgroundColor: theme.surface }]}>
      {isWide ? (
        <View style={[styles.sidebar, { backgroundColor: '#0B1A2E' }]}>
          <View style={{ flex: 1, minHeight: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {logoUrl ? (
                <Image
                  source={{ uri: logoUrl }}
                  style={{ width: 38, height: 38, borderRadius: 8, backgroundColor: '#FFFFFF' }}
                  resizeMode="contain"
                />
              ) : null}
              <View style={{ flex: 1 }}>
                <Text style={styles.brandTitle} numberOfLines={1}>
                  {user?.isSuperAdmin ? 'SMART QR' : tenant?.short_name || tenant?.display_name || 'SMART QR'}
                </Text>
                <Text style={styles.brandSub} numberOfLines={1}>
                  {user?.isSuperAdmin ? 'SUPER ADMIN' : tenant?.display_name ?? 'Workspace'}
                </Text>
              </View>
            </View>

            <TextInput
              value={moduleSearch}
              onChangeText={setModuleSearch}
              placeholder="Search modules..."
              placeholderTextColor="#64748B"
              style={styles.sidebarSearch}
            />

            <ScrollView style={{ flex: 1, marginTop: 10 }} showsVerticalScrollIndicator={false}>
              {navItems.map((item) => {
                if (item.children && item.children.length > 0) {
                  const childActive = item.children.some((c) => pathname === c.href);
                  const expanded = openGroups[item.label] !== false || childActive;
                  return (
                    <View key={`grp-${item.label}`} style={{ marginBottom: 4 }}>
                      <Pressable
                        onPress={() => setOpenGroups((g) => ({ ...g, [item.label]: !expanded }))}
                        style={[
                          styles.navItem,
                          { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
                          childActive && { backgroundColor: '#132B47' }
                        ]}
                      >
                        <Text style={[styles.navText, { fontWeight: '700', color: '#E2E8F0' }]}>
                          {item.label}
                        </Text>
                        <Text style={{ color: '#94A3B8', fontSize: 12, fontWeight: '800' }}>
                          {expanded ? '▾' : '▸'}
                        </Text>
                      </Pressable>
                      {expanded ? (
                        <View style={styles.subNavWrap}>
                          {item.children.map((sub) => {
                            const active = pathname === sub.href;
                            return (
                              <Pressable
                                key={sub.href}
                                onPress={() => router.push(sub.href as any)}
                                style={[
                                  styles.subNavItem,
                                  active && { backgroundColor: '#0D9488' }
                                ]}
                              >
                                <Text style={[styles.subNavText, active && { color: '#FFFFFF', fontWeight: '700' }]}>
                                  {sub.label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                }
                const active = pathname === item.href || (item.href === '/super/tenants' && pathname.startsWith('/super/tenants/'));
                return (
                  <Pressable
                    key={item.href}
                    onPress={() => router.push(item.href as any)}
                    style={[
                      styles.navItem,
                      active && { backgroundColor: '#0D9488' }
                    ]}
                  >
                    <Text style={[styles.navText, active && { color: '#FFFFFF', fontWeight: '700' }]}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          <Pressable
            onPress={async () => {
              await logout();
              router.replace('/login' as any);
            }}
            style={styles.logoutBtn}
          >
            <Text style={styles.logoutText}>Sign Out ({user?.fullName})</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.main}>
        <View style={[styles.topbar, { backgroundColor: '#FFFFFF', borderBottomColor: theme.border }, !isWide && { paddingHorizontal: 14, paddingVertical: 10, gap: 8 }]}>
          <View style={isWide ? { flex: 1, minWidth: 200 } : { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.pageTitle, { color: '#0F2747' }, !isWide && { fontSize: 18 }]} numberOfLines={2}>{title}</Text>
              {subtitle && isWide ? <Text style={[styles.pageSub, { color: theme.mutedText }]} numberOfLines={2}>{subtitle}</Text> : null}
            </View>
            {!isWide ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {!user?.isSuperAdmin ? (
                  <Pressable
                    accessibilityLabel="Toggle notifications"
                    onPress={handleBellPress}
                    style={[styles.bellBtn, bellOpen && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                  >
                    <Text style={{ fontSize: 15 }}>🔔</Text>
                    {unreadCount > 0 ? (
                      <View style={styles.bellBadge}>
                        <Text style={styles.bellBadgeTxt}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                      </View>
                    ) : null}
                  </Pressable>
                ) : null}
                {!user?.isSuperAdmin ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: wsConnected ? '#DCFCE7' : '#FFEDD5' }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: wsConnected ? '#16A34A' : '#EA580C' }} />
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: wsConnected ? '#166534' : '#9A3412' }}>
                      {wsConnected ? 'Live' : 'Offline'}
                    </Text>
                  </View>
                ) : null}
                <Pressable
                  onPress={async () => {
                    await logout();
                    router.replace('/login' as any);
                  }}
                  style={styles.topSignOutBtn}
                >
                  <Text style={{ color: '#DC2626', fontWeight: '800', fontSize: 11.5 }}>Sign Out</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
          {(headerRight || isWide) ? (
            <View style={[styles.topRight, !isWide && { width: '100%' }]}>
              {headerRight}
              {isWide && !user?.isSuperAdmin ? (
                <>
                  <Pressable
                    accessibilityLabel="Toggle notifications"
                    onPress={handleBellPress}
                    style={[styles.bellBtn, bellOpen && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                  >
                    <Text style={{ fontSize: 15 }}>🔔</Text>
                    {unreadCount > 0 ? (
                      <View style={styles.bellBadge}>
                        <Text style={styles.bellBadgeTxt}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                      </View>
                    ) : null}
                  </Pressable>
                  {user?.isUnitAdmin ? (
                    <Badge label={`Unit Admin: ${activeInstitution?.name ?? 'Scoped'}`} color="#4F46E5" />
                  ) : !user?.isTenantAdmin && user?.teacherScope === 'CLASS_TEACHER' && (user?.assignedClasses?.length ?? 0) > 0 ? (
                    <Badge label={`Class: ${user.assignedClasses!.join(', ')}`} color="#0D9488" />
                  ) : !user?.isTenantAdmin && user?.teacherScope === 'NON_CLASS_VIEW_ALL' ? (
                    <Badge label="Non-Class (View All)" color="#6366F1" />
                  ) : null}
                  <Badge label={wsConnected ? 'Live WS' : 'Offline Mode'} color={wsConnected ? '#16A34A' : '#EA580C'} />
                  <Badge label={syncLabel} color={theme.accent} />
                </>
              ) : null}
              {isWide ? (
                <Pressable
                  onPress={async () => {
                    await logout();
                    router.replace('/login' as any);
                  }}
                  style={styles.topSignOutBtn}
                >
                  <Text style={{ color: '#DC2626', fontWeight: '800', fontSize: 12 }}>Sign Out</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

        {!user?.isSuperAdmin && institutions.length > 0 ? (
          isPhone ? (
            <View style={styles.mobileUnitWrap}>
              <Pressable onPress={() => setUnitPickerOpen(true)} style={styles.mobileUnitBtn}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 10, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>Active Unit</Text>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: theme.primary }} numberOfLines={1}>
                    {activeInstitution ? `${activeInstitution.name} (${activeInstitution.unit_type.replace('_', ' ')})` : 'Select Unit'}
                  </Text>
                </View>
                <Text style={{ fontSize: 14, fontWeight: '900', color: theme.primary }}>▾</Text>
              </Pressable>
            </View>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.instStrip}
              contentContainerStyle={styles.instStripContent}
            >
              {institutions.map((inst) => {
                const active = activeInstitution?.id === inst.id;
                return (
                  <Pressable
                    key={inst.id}
                    onPress={() => setActiveInstitution(inst)}
                    style={[
                      styles.instChip,
                      {
                        borderColor: active ? theme.primary : theme.border,
                        backgroundColor: active ? `${theme.primary}12` : '#FFFFFF'
                      }
                    ]}
                  >
                    <Text style={{ color: active ? theme.primary : theme.mutedText, fontWeight: active ? '700' : '500', fontSize: 13 }}>
                      {inst.name} ({inst.unit_type.replace('_', ' ')})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )
        ) : null}

        {stickySubHeader ? (
          <View style={[styles.stickySubHeader, !isWide && { paddingHorizontal: 12, paddingVertical: 8 }]}>{stickySubHeader}</View>
        ) : null}

        {/* Full-width viewport content — safe bottom padding for mobile bottom nav */}
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={[styles.content, !isWide && { padding: 12, paddingBottom: 92 }]}
        >
          {children}
        </ScrollView>
      </View>

      {/* BELL NOTIFICATION POPOVER MODAL (closes on outside click or tapping Bell again) */}
      <Modal visible={bellOpen} transparent animationType="fade" onRequestClose={() => setBellOpen(false)}>
        <Pressable style={styles.bellBackdrop} onPress={() => setBellOpen(false)}>
          <Pressable style={styles.bellPopover} onPress={() => {}}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>
                🔔 Alerts &amp; Inbox ({unreadCount} unread)
              </Text>
              <Pressable onPress={() => setBellOpen(false)} style={styles.sheetCloseBtn}>
                <Text style={{ fontSize: 14, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 320, marginVertical: 8 }}>
              {bellItems.length === 0 ? (
                <Text style={{ fontSize: 12.5, color: '#64748B', paddingVertical: 14, textAlign: 'center' }}>
                  You&apos;re all caught up — no notifications yet.
                </Text>
              ) : (
                bellItems.map((n) => {
                  const pinMatch = String(n.body || '').match(/pinResetToken=([A-Za-z0-9_-]+)/);
                  return (
                  <Pressable
                    key={n.id}
                    onPress={() => {
                      if (!n.is_read) void markBellRead(n.id);
                      if (pinMatch?.[1]) {
                        setBellOpen(false);
                        router.push(`${base}/parent?pinResetToken=${encodeURIComponent(pinMatch[1])}&via=PORTAL` as any);
                      }
                    }}
                    style={[
                      { padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 6, backgroundColor: '#FFFFFF' },
                      !n.is_read && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }
                    ]}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>
                      {!n.is_read ? '● ' : ''}{n.title}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }} numberOfLines={2}>
                      {n.body}
                    </Text>
                    {pinMatch?.[1] ? (
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0D9488', marginTop: 4 }}>
                        Tap to Reset Wallet PIN →
                      </Text>
                    ) : null}
                  </Pressable>
                  );
                })
              )}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10 }}>
              <Pressable
                onPress={() => {
                  setBellOpen(false);
                  router.push(`${base}/notifications` as any);
                }}
                style={{ flex: 1, backgroundColor: '#0F2747', paddingVertical: 9, borderRadius: 8, alignItems: 'center' }}
              >
                <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 12.5 }}>Open Full Inbox</Text>
              </Pressable>
              <Pressable
                onPress={() => setBellOpen(false)}
                style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center' }}
              >
                <Text style={{ color: '#334155', fontWeight: '700', fontSize: 12.5 }}>Close</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* MOBILE FIXED BOTTOM APP NAV BAR */}
      {!isWide ? (
        <View style={styles.bottomNav}>
          {primaryMobileNav.map((item) => {
            const active = pathname === item.href || (item.href === '/super/tenants' && pathname.startsWith('/super/tenants/'));
            return (
              <Pressable key={item.href} onPress={() => mobileNavigate(item.href)} style={styles.bottomNavItem}>
                <Text style={{ fontSize: 18, opacity: active ? 1 : 0.65 }}>{item.icon}</Text>
                <Text style={[styles.bottomNavLabel, active && { color: '#0D9488', fontWeight: '800' }]} numberOfLines={1}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
          <Pressable onPress={() => setMoreOpen(true)} style={styles.bottomNavItem}>
            <Text style={{ fontSize: 18, opacity: moreOpen ? 1 : 0.7 }}>☰</Text>
            <Text style={[styles.bottomNavLabel, moreOpen && { color: '#0D9488', fontWeight: '800' }]}>More</Text>
          </Pressable>
        </View>
      ) : null}

      {/* MOBILE "MORE" SLIDE-UP MENU DRAWER */}
      <Modal visible={moreOpen} transparent animationType="slide" onRequestClose={() => setMoreOpen(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setMoreOpen(false)}>
          <Pressable style={styles.sheetCard} onPress={() => {}}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747' }} numberOfLines={1}>
                  {user?.isSuperAdmin ? 'Super Admin Menu' : tenant?.display_name || 'Workspace Menu'}
                </Text>
                <Text style={{ fontSize: 12, color: '#64748B' }} numberOfLines={1}>{user?.fullName}</Text>
              </View>
              <Pressable onPress={() => setMoreOpen(false)} style={styles.sheetCloseBtn}>
                <Text style={{ fontSize: 15, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {allNav.map((item) => {
                if (item.children && item.children.length > 0) {
                  return (
                    <View key={`mgrp-${item.label}`} style={{ marginBottom: 8 }}>
                      <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#64748B', textTransform: 'uppercase', marginBottom: 4, paddingHorizontal: 4 }}>
                        {item.icon ? `${item.icon} ` : ''}{item.label}
                      </Text>
                      {item.children.map((sub) => {
                        const active = pathname === sub.href;
                        return (
                          <Pressable
                            key={sub.href}
                            onPress={() => mobileNavigate(sub.href)}
                            style={[styles.drawerRow, { marginLeft: 10 }, active && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                          >
                            <Text style={{ fontSize: 14, fontWeight: active ? '800' : '600', color: active ? '#0F766E' : '#0F172A' }}>
                              {sub.label}
                            </Text>
                            {active ? <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488' }}>ACTIVE</Text> : <Text style={{ color: '#94A3B8' }}>›</Text>}
                          </Pressable>
                        );
                      })}
                    </View>
                  );
                }
                const active = pathname === item.href;
                return (
                  <Pressable
                    key={item.href}
                    onPress={() => mobileNavigate(item.href)}
                    style={[styles.drawerRow, active && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                  >
                    <Text style={{ fontSize: 14.5, fontWeight: active ? '800' : '600', color: active ? '#0F766E' : '#0F172A' }}>
                      {item.label}
                    </Text>
                    {active ? <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488' }}>ACTIVE</Text> : <Text style={{ color: '#94A3B8' }}>›</Text>}
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              onPress={async () => {
                setMoreOpen(false);
                await logout();
                router.replace('/login' as any);
              }}
              style={styles.drawerLogoutBtn}
            >
              <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 14 }}>Sign Out ({user?.fullName})</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* MOBILE INSTITUTION / UNIT PICKER MODAL */}
      <Modal visible={unitPickerOpen} transparent animationType="fade" onRequestClose={() => setUnitPickerOpen(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setUnitPickerOpen(false)}>
          <Pressable style={styles.sheetCard} onPress={() => {}}>
            <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747', marginBottom: 10 }}>Switch Campus Unit</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              {institutions.map((inst) => {
                const active = activeInstitution?.id === inst.id;
                return (
                  <Pressable
                    key={inst.id}
                    onPress={() => {
                      setActiveInstitution(inst);
                      setUnitPickerOpen(false);
                    }}
                    style={[styles.drawerRow, active && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F2747' }}>{inst.name}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>{inst.unit_type.replace('_', ' ')}</Text>
                    </View>
                    {active ? <Text style={{ fontSize: 14, fontWeight: '900', color: '#0D9488' }}>✓</Text> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', width: '100%' },
  sidebar: {
    width: 244,
    padding: 16,
    justifyContent: 'space-between',
    height: Platform.OS === 'web' ? ('100vh' as any) : undefined,
    position: Platform.OS === 'web' ? ('sticky' as any) : undefined,
    top: 0,
    overflow: 'hidden'
  },
  topSignOutBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#FCA5A5',
    backgroundColor: '#FEF2F2'
  },
  bellBtn: {
    position: 'relative',
    width: 36,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center'
  },
  bellBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.28)',
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    paddingTop: 62,
    paddingRight: 16,
    paddingLeft: 16
  },
  bellPopover: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    padding: 14
  },
  bellBadge: {
    position: 'absolute',
    top: -5,
    right: -5,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center'
  },
  bellBadgeTxt: { color: '#FFFFFF', fontSize: 10, fontWeight: '900' },
  brandTitle: { color: '#5EEAD4', fontSize: 19, fontWeight: '900', letterSpacing: 1 },
  brandSub: { color: '#94A3B8', fontSize: 11, fontWeight: '700', marginTop: 2, letterSpacing: 1 },
  sidebarSearch: {
    marginTop: 14,
    backgroundColor: '#132640',
    color: '#F8FAFC',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    borderWidth: 1,
    borderColor: '#1E3A5F'
  },
  navItem: { paddingVertical: 11, paddingHorizontal: 12, borderRadius: 8, marginBottom: 4 },
  navText: { color: '#CBD5E1', fontSize: 14, fontWeight: '500' },
  subNavWrap: { paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: '#1E3A5F', marginLeft: 12, marginBottom: 4 },
  subNavItem: { paddingVertical: 9, paddingHorizontal: 10, borderRadius: 7, marginBottom: 3 },
  subNavText: { color: '#CBD5E1', fontSize: 13, fontWeight: '500' },
  logoutBtn: { borderTopWidth: 1, borderTopColor: '#1E293B', paddingTop: 14, minHeight: 44, justifyContent: 'center' },
  logoutText: { color: '#F8FAFC', fontSize: 13, fontWeight: '600' },
  main: { flex: 1, minWidth: 0, width: '100%' },
  topbar: {
    width: '100%',
    flexGrow: 0,
    flexShrink: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
    gap: 10
  },
  pageTitle: { fontSize: 22, fontWeight: '900' },
  pageSub: { fontSize: 13, marginTop: 2 },
  topRight: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%', minWidth: 0 },
  mobileNav: {
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0'
  },
  stripContent: { alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  mobileChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999 },
  instStrip: {
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: '#F1F5F9',
    borderBottomWidth: 1,
    borderBottomColor: '#CBD5E1'
  },
  instStripContent: { alignItems: 'center', paddingHorizontal: 24, paddingVertical: 10, gap: 8 },
  instChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  content: { padding: 24, width: '100%' },
  stickySubHeader: {
    width: '100%',
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: '#F8FAFC',
    borderBottomWidth: 1,
    borderBottomColor: '#CBD5E1',
    paddingHorizontal: 24,
    paddingVertical: 10,
    zIndex: 20
  },
  mobileUnitWrap: {
    backgroundColor: '#F1F5F9',
    borderBottomWidth: 1,
    borderBottomColor: '#CBD5E1',
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  mobileUnitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 46
  },
  bottomNav: {
    position: Platform.OS === 'web' ? ('fixed' as any) : 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#CBD5E1',
    zIndex: 60,
    paddingHorizontal: 4,
    paddingBottom: Platform.OS === 'web' ? ('env(safe-area-inset-bottom)' as any) : 0
  },
  bottomNavItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    minHeight: 48
  },
  bottomNavLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#475569',
    marginTop: 2
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    justifyContent: 'flex-end'
  },
  sheetCard: {
    width: '100%',
    maxHeight: '85%',
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 18,
    paddingBottom: 24
  },
  sheetCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center'
  },
  drawerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 6
  },
  drawerLogoutBtn: {
    marginTop: 12,
    backgroundColor: '#DC2626',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center'
  }
});
