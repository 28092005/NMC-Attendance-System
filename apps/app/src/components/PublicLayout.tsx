import { usePathname, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { apiRequest } from '@/api/client';

export interface CustomSiteField {
  key: string;
  label: string;
  value: string;
  placement: 'HEADER' | 'HERO' | 'FOOTER' | 'CONTACT';
  sort_order: number;
  is_active: boolean;
}

export interface SiteInfo {
  brand_name: string;
  tagline: string;
  contact_email: string;
  contact_phone: string;
  contact_address: string;
  support_hours: string;
  hero_cta_label: string;
  custom_fields?: CustomSiteField[];
}

const DEFAULT_SITE: SiteInfo = {
  brand_name: 'One Smart ID QR',
  tagline: 'Unified ID Attendance, Gate Safety, Hostel, PG & Mess Management for Schools, PU Colleges & Campuses',
  contact_email: 'sales@campusattendance.local',
  contact_phone: '+91-9000000000',
  contact_address: 'Bengaluru, Karnataka, India',
  support_hours: 'Mon–Sat, 9:00 AM – 6:30 PM IST',
  hero_cta_label: 'Request a Demo',
  custom_fields: []
};

export function useSiteInfo(): SiteInfo {
  const [site, setSite] = useState<SiteInfo>(DEFAULT_SITE);
  useEffect(() => {
    apiRequest<{ site: SiteInfo | null }>('/api/v1/public/site', { skipAuth: true })
      .then((res) => {
        if (res.site) setSite(res.site);
      })
      .catch(() => undefined);
  }, []);
  return site;
}

/** Crisp geometric QR finder emblem (zero external assets required). */
export function QrBrandMark({ size = 40 }: { size?: number }) {
  const cell = Math.max(3, Math.floor(size / 8));
  const sq = cell * 3;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
        backgroundColor: '#0D9488',
        borderWidth: 2,
        borderColor: '#5EEAD4',
        padding: Math.max(4, Math.floor(size * 0.14)),
        justifyContent: 'space-between'
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <View style={{ width: sq, height: sq, borderRadius: 2, borderWidth: 2, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: Math.max(3, cell), height: Math.max(3, cell), backgroundColor: '#FCD34D' }} />
        </View>
        <View style={{ width: sq, height: sq, borderRadius: 2, borderWidth: 2, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: Math.max(3, cell), height: Math.max(3, cell), backgroundColor: '#FFFFFF' }} />
        </View>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <View style={{ width: sq, height: sq, borderRadius: 2, borderWidth: 2, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: Math.max(3, cell), height: Math.max(3, cell), backgroundColor: '#FFFFFF' }} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: sq, height: sq, gap: 1, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: cell, height: cell, backgroundColor: '#FCD34D' }} />
          <View style={{ width: cell, height: cell, backgroundColor: '#FFFFFF' }} />
          <View style={{ width: cell, height: cell, backgroundColor: '#FFFFFF' }} />
          <View style={{ width: cell, height: cell, backgroundColor: '#0A192F' }} />
        </View>
      </View>
    </View>
  );
}

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const isPhone = width < 768;
  const [menuOpen, setMenuOpen] = useState(false);
  const site = useSiteInfo();

  const navLinks = [
    { label: 'Home', href: '/' },
    { label: 'Plans & Pricing', href: '/plans' },
    { label: 'Sales Enquiry', href: '/enquiry' },
    { label: 'Free Trial', href: '/demo' }
  ];

  const go = (href: string) => {
    setMenuOpen(false);
    router.push(href as any);
  };

  return (
    <ScrollView
      style={Platform.OS === 'web' ? ({ width: '100%', overflowX: 'hidden' } as any) : undefined}
      contentContainerStyle={styles.page}
    >
      <View style={[styles.header, isPhone && { paddingHorizontal: 14, paddingVertical: 12 }]}>
        <View style={[styles.headerTopRow, !isPhone && { width: 'auto' }]}>
          <Pressable onPress={() => go('/')} style={styles.brandWrap}>
            <QrBrandMark size={isPhone ? 36 : 42} />
            <View style={{ flexShrink: 1 }}>
              <Text style={[styles.brandName, isPhone && { fontSize: 16 }]} numberOfLines={1}>
                {site.brand_name}
              </Text>
              <Text style={[styles.brandSub, isPhone && { fontSize: 8.5, letterSpacing: 0.7 }]} numberOfLines={1}>
                SCHOOL · PU COLLEGE · HOSTEL · PG · MESS
              </Text>
            </View>
          </Pressable>

          {isPhone ? (
            <Pressable
              onPress={() => setMenuOpen((v) => !v)}
              style={styles.menuBtn}
              accessibilityLabel="Toggle navigation menu"
            >
              <Text style={styles.menuBtnTxt}>{menuOpen ? '✕' : '☰'}</Text>
            </Pressable>
          ) : null}
        </View>

        {!isPhone ? (
          <View style={styles.navRow}>
            {navLinks.map((n) => {
              const active = pathname === n.href;
              return (
                <Pressable
                  key={n.href}
                  onPress={() => go(n.href)}
                  style={[styles.navLink, active && styles.navLinkActive]}
                >
                  <Text style={[styles.navText, active && styles.navTextActive]}>{n.label}</Text>
                  {active ? <View style={styles.activeDot} /> : null}
                </Pressable>
              );
            })}
            <Pressable onPress={() => go('/demo')} style={styles.demoBtn}>
              <Text style={styles.demoBtnText}>Free Trial</Text>
            </Pressable>
            <Pressable onPress={() => go('/login')} style={styles.loginBtn}>
              <Text style={styles.loginBtnText}>Portal Login →</Text>
            </Pressable>
          </View>
        ) : menuOpen ? (
          <View style={styles.mobileMenu}>
            {navLinks.map((n) => {
              const active = pathname === n.href;
              return (
                <Pressable
                  key={n.href}
                  onPress={() => go(n.href)}
                  style={[styles.mobileMenuItem, active && { backgroundColor: '#132640' }]}
                >
                  <Text style={[styles.navText, active && styles.navTextActive]}>{n.label}</Text>
                </Pressable>
              );
            })}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              <Pressable onPress={() => go('/demo')} style={[styles.demoBtn, { flex: 1, marginLeft: 0, alignItems: 'center' }]}>
                <Text style={styles.demoBtnText}>Book Demo</Text>
              </Pressable>
              <Pressable onPress={() => go('/login')} style={[styles.loginBtn, { flex: 1, marginLeft: 0, alignItems: 'center' }]}>
                <Text style={styles.loginBtnText}>Login →</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      {/* Dual-tone gold → teal brand ribbon */}
      <View style={styles.ribbonRow}>
        <View style={{ flex: 2, backgroundColor: '#0D9488' }} />
        <View style={{ flex: 1, backgroundColor: '#4F46E5' }} />
        <View style={{ flex: 1, backgroundColor: '#D97706' }} />
      </View>

      {(site.custom_fields ?? []).filter((cf) => cf.placement === 'HEADER' && cf.is_active !== false).length > 0 ? (
        <View style={{ width: '100%', backgroundColor: '#112240', paddingHorizontal: 20, paddingVertical: 6, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 16 }}>
          {(site.custom_fields ?? [])
            .filter((cf) => cf.placement === 'HEADER' && cf.is_active !== false)
            .map((cf) => (
              <Text key={cf.key} style={{ color: '#FCD34D', fontSize: 12, fontWeight: '700' }}>
                {cf.label}: {cf.value}
              </Text>
            ))}
        </View>
      ) : null}

      <View style={styles.body}>{children}</View>

      <View style={styles.footer}>
        <View style={styles.ribbonRow}>
          <View style={{ flex: 1, backgroundColor: '#D97706' }} />
          <View style={{ flex: 2, backgroundColor: '#0D9488' }} />
          <View style={{ flex: 1, backgroundColor: '#4F46E5' }} />
        </View>
        <View style={[styles.footerInner, isPhone && { flexDirection: 'column', paddingHorizontal: 16, paddingTop: 26, gap: 22 }]}>
          <View style={isPhone ? { width: '100%' } : { flex: 1.4, minWidth: 240 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 }}>
              <QrBrandMark size={34} />
              <View>
                <Text style={styles.footerTitle}>{site.brand_name}</Text>
                <Text style={{ color: '#5EEAD4', fontSize: 10, fontWeight: '800', letterSpacing: 1 }}>
                  MULTI-TENANT CAMPUS CLOUD
                </Text>
              </View>
            </View>
            <Text style={styles.footerText}>{site.tagline}</Text>
            <View style={styles.footerBadges}>
              <View style={styles.secPill}><Text style={styles.secPillTxt}>Campus Isolated</Text></View>
              <View style={styles.secPill}><Text style={styles.secPillTxt}>Time Constrained Queue</Text></View>
              <View style={styles.secPill}><Text style={styles.secPillTxt}>Signed ID</Text></View>
              <View style={styles.secPill}><Text style={styles.secPillTxt}>Audit Logged</Text></View>
            </View>
          </View>

          <View style={isPhone ? { width: '100%' } : { flex: 1, minWidth: 180 }}>
            <Text style={styles.footerHeading}>Campus Units</Text>
            <Text style={styles.footerUnit}>🏫  K-12 Schools</Text>
            <Text style={styles.footerUnit}>🎓  PU & Degree Colleges</Text>
            <Text style={styles.footerUnit}>🏠  Day & Residential Hostels</Text>
            <Text style={styles.footerUnit}>🛏  PGs & Co-Living</Text>
            <Text style={styles.footerUnit}>🍽  Dining Halls & Mess</Text>
            <Text style={styles.footerUnit}>☕  Campus Canteens</Text>
            <Text style={styles.footerUnit}>🚌  Bus & Transport</Text>
          </View>

          <View style={isPhone ? { width: '100%' } : { flex: 1, minWidth: 160 }}>
            <Text style={styles.footerHeading}>Platform</Text>
            <Pressable onPress={() => router.push('/' as any)}>
              <Text style={styles.footerLink}>Home & Role Workflows</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/plans' as any)}>
              <Text style={styles.footerLink}>Plans & Comparison</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/enquiry' as any)}>
              <Text style={styles.footerLink}>Sales Enquiry</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/demo' as any)}>
              <Text style={styles.footerLink}>Request Free Trial</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/login' as any)}>
              <Text style={styles.footerLink}>Organization Portal Login</Text>
            </Pressable>
          </View>

          <View style={isPhone ? { width: '100%' } : { flex: 1.1, minWidth: 200 }}>
            <Text style={styles.footerHeading}>Contact & Onboarding</Text>
            <Text style={styles.footerText}>✉  {site.contact_email}</Text>
            <Text style={styles.footerText}>☎  {site.contact_phone}</Text>
            <Text style={styles.footerText}>📍  {site.contact_address}</Text>
            <Text style={styles.footerText}>🕒  {site.support_hours}</Text>
            {(site.custom_fields ?? [])
              .filter((cf) => (cf.placement === 'FOOTER' || cf.placement === 'CONTACT') && cf.is_active !== false)
              .map((cf) => (
                <Text key={cf.key} style={styles.footerText}>
                  •  {cf.label}: {cf.value}
                </Text>
              ))}
          </View>
        </View>
        <View style={[styles.footerBottom, isPhone && { paddingHorizontal: 16 }]}>
          <Text style={styles.copyright}>
            © {new Date().getFullYear()} {site.brand_name}. Organizations are onboarded securely by the platform team — no public self-registration.
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, backgroundColor: '#F1F5F9', width: '100%', maxWidth: '100%' },
  header: {
    width: '100%',
    backgroundColor: '#0A192F',
    paddingHorizontal: 32,
    paddingVertical: 14,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  headerTopRow: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  ribbonRow: { width: '100%', height: 4, flexDirection: 'row' },
  brandWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1, minWidth: 0 },
  menuBtn: { width: 42, height: 40, borderRadius: 8, backgroundColor: '#132640', borderWidth: 1, borderColor: '#1E3A5F', alignItems: 'center', justifyContent: 'center' },
  menuBtnTxt: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  mobileMenu: { width: '100%', paddingTop: 10, borderTopWidth: 1, borderTopColor: '#1E293B', gap: 4 },
  mobileMenuItem: { paddingHorizontal: 12, paddingVertical: 11, borderRadius: 8 },
  brandName: { color: '#FFFFFF', fontSize: 19, fontWeight: '900', letterSpacing: 0.2 },
  brandSub: { color: '#FCD34D', fontSize: 9, fontWeight: '800', letterSpacing: 1.2, marginTop: 1 },
  navRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  navLink: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  navLinkActive: { backgroundColor: '#132640' },
  navText: { color: '#CBD5E1', fontSize: 14, fontWeight: '600' },
  navTextActive: { color: '#5EEAD4', fontWeight: '800' },
  activeDot: { width: 18, height: 2, backgroundColor: '#2DD4BF', borderRadius: 2, marginTop: 3 },
  demoBtn: {
    backgroundColor: '#D97706',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    marginLeft: 6
  },
  demoBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  loginBtn: {
    backgroundColor: '#0D9488',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    marginLeft: 4
  },
  loginBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  body: { flex: 1, width: '100%' },
  footer: { width: '100%', backgroundColor: '#071324' },
  footerInner: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 28, paddingHorizontal: 32, paddingTop: 38, paddingBottom: 28 },
  footerTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '900' },
  footerHeading: { color: '#FCD34D', fontSize: 11, fontWeight: '800', marginBottom: 10, textTransform: 'uppercase', letterSpacing: 1.2 },
  footerText: { color: '#CBD5E1', fontSize: 13, marginBottom: 6, lineHeight: 20 },
  footerUnit: { color: '#E2E8F0', fontSize: 13, marginBottom: 6 },
  footerLink: { color: '#FFFFFF', fontSize: 13, marginBottom: 8, fontWeight: '600' },
  footerBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  secPill: { backgroundColor: '#112240', borderWidth: 1, borderColor: '#2DD4BF44', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  secPillTxt: { color: '#5EEAD4', fontSize: 11, fontWeight: '700' },
  footerBottom: { borderTopWidth: 1, borderTopColor: '#1E293B', paddingHorizontal: 32, paddingVertical: 16 },
  copyright: { color: '#94A3B8', fontSize: 12 },
  ...(Platform.OS === 'web' ? {} : {})
});
