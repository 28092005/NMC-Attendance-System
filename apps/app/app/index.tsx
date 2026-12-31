import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { PublicLayout, useSiteInfo } from '@/components/PublicLayout';

const CAMPUS_UNITS = [
  { icon: '🏫', label: 'K-12 Schools', color: '#0D9488' },
  { icon: '🎓', label: 'PU & Degree Colleges', color: '#4F46E5' },
  { icon: '🏠', label: 'Day & Residential Hostels', color: '#0284C7' },
  { icon: '🍽', label: 'Dining Halls & Mess', color: '#D97706' },
  { icon: '☕', label: 'Campus Canteens', color: '#EA580C' },
  { icon: '🚌', label: 'Bus & Transport', color: '#16A34A' }
];

const CAMPUS_DAY_TIMELINE = [
  { time: '07:30 AM', title: 'Gate Entry Opens', desc: 'Guard switches kiosk to Gate Entry mode; signed QR scans verify photo on-device.', color: '#0D9488', tag: 'ON-TIME' },
  { time: '08:00 AM', title: 'On-Time Cutoff', desc: 'Arrivals after cutoff automatically flag LATE (Orange) with instant parent notice.', color: '#EA580C', tag: 'CUTOFF' },
  { time: '09:10 AM', title: 'Classroom Roll Confirm', desc: 'Teachers see gate-prefilled rolls and confirm Present / Absent / Missing-in-Class.', color: '#4F46E5', tag: 'CLASS' },
  { time: '12:30 PM', title: 'Mess & Canteen Window', desc: 'One-meal-per-slot QR check prevents double meals and supports wallet PIN rules.', color: '#D97706', tag: 'DINING' },
  { time: '01:45 PM', title: 'Approved Half-Day Exit', desc: 'Single-use exit pass approved by Class Teacher & Principal before gate release.', color: '#0284C7', tag: 'PASS' },
  { time: '04:00 PM', title: 'School Dismissal & Bus', desc: 'Exit scan logs departure; hostel wardens switch to evening curfew check-in.', color: '#16A34A', tag: 'EXIT' }
];

const ROLE_SHOWCASE = [
  {
    key: 'principal',
    label: 'Principal / Admin',
    icon: '🎓',
    color: '#0F2747',
    accent: '#0D9488',
    tagline: 'One command console across every school wing, college, hostel & mess.',
    platform: 'Web Portal + Mobile',
    highlights: [
      'Configure timings, late cutoffs, holidays & meal windows with versioned history',
      'Build custom campus roles using View / Edit / Delete permission matrices',
      'Multi-step gate pass approvals, leave delegation & backup routing',
      'Monitor live attendance counts, abuse alerts & immutable audit logs'
    ],
    mockTitle: 'Principal Live Overview',
    mockRows: [
      { badge: 'GATE 1', text: 'Online · Synced v3 rules · 0 conflicts', tone: '#16A34A' },
      { badge: 'ALERT', text: 'Missing-in-class check awaiting roll confirm', tone: '#EA580C' },
      { badge: 'PASS', text: 'Half-day medical exit ready for final approval', tone: '#4F46E5' }
    ]
  },
  {
    key: 'teacher',
    label: 'Teachers & Faculty',
    icon: '👩‍🏫',
    color: '#4F46E5',
    accent: '#6366F1',
    tagline: 'Confirm class attendance in seconds — never re-mark students from paper.',
    platform: 'Mobile App + Web',
    highlights: [
      'Gate-prefilled attendance roll highlights Present, Late & Missing-in-Class',
      'Edit lock window protects records after configured grace minutes',
      'Apply for planned leave or half-day with mandatory substitute details',
      'Approve student class-level gate passes right from your phone'
    ],
    mockTitle: 'Class Roll — Prefilled from Gate',
    mockRows: [
      { badge: 'ON-TIME', text: 'Scanned at main gate before 08:00 AM', tone: '#16A34A' },
      { badge: 'LATE', text: 'Flagged at gate — verify seating in class', tone: '#EA580C' },
      { badge: 'MISSING', text: 'Entered gate, not yet marked in roll', tone: '#DC2626' }
    ]
  },
  {
    key: 'guard',
    label: 'Gate Guards / Kiosk',
    icon: '🛡',
    color: '#0D9488',
    accent: '#14B8A6',
    tagline: 'Big colour-coded feedback designed for bright sunlight & fast morning queues.',
    platform: 'Mobile / Tablet Kiosk',
    highlights: [
      'Green (Valid), Orange (Late), Red (Blocked) with distinct sound & icon cues',
      'Photo verification stops buddy-punching & borrowed ID cards',
      'Offline-first local scan queue survives Wi-Fi/power outages',
      'PIN-locked kiosk mode & temporary one-day pass issuance for forgotten cards'
    ],
    mockTitle: 'Main Gate Kiosk Display',
    mockRows: [
      { badge: 'VALID', text: 'Photo matched · Gate Entry logged locally', tone: '#16A34A' },
      { badge: 'REPEAT', text: '3rd scan within 5 min · Supervisor alerted', tone: '#991B1B' },
      { badge: 'OFFLINE', text: 'Outbox queued safely · Auto-syncs on network', tone: '#0284C7' }
    ]
  },
  {
    key: 'warden',
    label: 'Hostel Wardens',
    icon: '🏠',
    color: '#0284C7',
    accent: '#0EA5E9',
    tagline: 'Keep day & residential hostels safe with clear curfew and outing logs.',
    platform: 'Mobile App + Web',
    highlights: [
      'Separate hostel unit configuration, timings & staff roles per wing',
      'Approved outing & return tracking tied to student ID QR cards',
      'Instant alerts when a boarder misses evening return window',
      'Unified audit history shared cleanly with campus leadership'
    ],
    mockTitle: 'Hostel Wing — Evening Curfew',
    mockRows: [
      { badge: 'IN', text: 'Returned & scanned inside hostel wing', tone: '#16A34A' },
      { badge: 'OUTING', text: 'On approved pass until 06:30 PM', tone: '#D97706' },
      { badge: 'OVERDUE', text: 'Past return time · Escalated to warden', tone: '#DC2626' }
    ]
  },
  {
    key: 'mess',
    label: 'Mess & Canteen',
    icon: '🍽',
    color: '#D97706',
    accent: '#F59E0B',
    tagline: 'Eliminate duplicate meal claims and speed up lunch lines with QR scans.',
    platform: 'Tablet / Phone Scanner',
    highlights: [
      'Configurable Breakfast, Lunch & Dinner windows enforced automatically',
      'Strict one-meal-per-slot rule stops repeat scans instantly',
      'm-Wallet balance tracking & optional 4/6-digit payment PIN support',
      'Low-balance alerts and clear meal headcount summaries'
    ],
    mockTitle: 'Dining Hall — Lunch Slot',
    mockRows: [
      { badge: 'SERVED', text: 'Lunch slot verified · Deducted via wallet', tone: '#16A34A' },
      { badge: 'DUPLICATE', text: 'Already scanned for Lunch today · Blocked', tone: '#DC2626' },
      { badge: 'LOW BAL', text: 'Wallet below configured ₹ threshold', tone: '#EA580C' }
    ]
  },
  {
    key: 'parents',
    label: 'Parents & Students',
    icon: '👨‍👩‍👧',
    color: '#16A34A',
    accent: '#22C55E',
    tagline: 'Peace of mind for families from morning gate entry to evening departure.',
    platform: 'Alerts & ID Card',
    highlights: [
      'Instant notification on gate entry, late flag, approved exit & dismissal',
      'Zero personal data printed inside QR — only a signed opaque token hash',
      'Automatic holiday & exam-day notification suppression',
      'Durable Level H/Q QR ID card scans reliably even after everyday wear'
    ],
    mockTitle: 'Guardian Notification Feed',
    mockRows: [
      { badge: 'ENTRY', text: 'Checked in at Gate 1 — On Time', tone: '#16A34A' },
      { badge: 'EXIT PASS', text: 'Half-day pass approved by class teacher', tone: '#0284C7' },
      { badge: 'HOLIDAY', text: 'Campus closed tomorrow — alerts paused', tone: '#64748B' }
    ]
  },
  {
    key: 'transport',
    label: 'Bus & Transport',
    icon: '🚌',
    color: '#7C3AED',
    accent: '#8B5CF6',
    tagline: 'Boarding/drop checkpoints & delay-alert hooks ready as you scale.',
    platform: 'Mobile App (Optional Add-on)',
    highlights: [
      'Pickup & drop QR scan rules configurable per organization',
      'Delay alert threshold triggers guardian notice automatically',
      'Toggleable via Product SKU & Plan Entitlements per campus',
      'Live GPS tracking hooks reserved for upcoming transport phase'
    ],
    mockTitle: 'Transport Module (Add-on Ready)',
    mockRows: [
      { badge: 'PICKUP', text: 'Student boarded morning route bus', tone: '#16A34A' },
      { badge: 'DELAY', text: 'Alert rule triggers after configured min', tone: '#EA580C' },
      { badge: 'GPS', text: 'Tracking hook planned in later phase', tone: '#7C3AED' }
    ]
  }
];

const CORE_PILLARS = [
  { icon: '⚡', color: '#0D9488', title: 'Offline-First Resilience', desc: 'Scans save locally with UUID idempotency and sync safely whenever internet returns — zero lost morning entries.' },
  { icon: '🛡', color: '#4F46E5', title: 'Signed Zero-PII QR Cards', desc: 'No names, phone numbers or addresses inside the QR. Level H/Q error correction handles scratches and faded prints.' },
  { icon: '🏢', color: '#0F2747', title: 'True Multi-Tenant Isolation', desc: 'Every school, college, hostel & mess stays completely separated by PostgreSQL Row-Level Security.' },
  { icon: '🎨', color: '#D97706', title: 'White-Label Org Portals', desc: 'Each organization gets its own branded login URL (/:slug/portal), logo, favicon, colours & layout mode.' },
  { icon: '🔐', color: '#DC2626', title: 'Role & Credential Security', desc: 'Argon2id hashing, 72-hour forced temp password change, 6-digit OTP reset, lockout & append-only audit logs.' },
  { icon: '📋', color: '#16A34A', title: 'Immutable Rule Versioning', desc: 'Every timing or holiday edit creates a new version (v1 → v2 → v3) with change summary & instant WebSocket sync.' }
];

const QR_PATTERN = [
  1, 1, 1, 0, 1, 1, 1,
  1, 0, 1, 1, 1, 0, 1,
  1, 1, 1, 0, 1, 1, 1,
  0, 1, 0, 1, 0, 1, 0,
  1, 1, 1, 1, 0, 1, 1,
  1, 0, 1, 0, 1, 0, 1,
  1, 1, 1, 0, 1, 1, 0
];

export default function WelcomePage() {
  const router = useRouter();
  const site = useSiteInfo();
  const [activeRoleKey, setActiveRoleKey] = useState(ROLE_SHOWCASE[0].key);
  const activeRole = ROLE_SHOWCASE.find((r) => r.key === activeRoleKey) ?? ROLE_SHOWCASE[0];

  return (
    <PublicLayout>
      {/* 1. Split Hero with Live Gate Preview + Signed QR ID Card */}
      <View style={styles.hero}>
        <View style={styles.heroInner}>
          <View style={styles.heroLeft}>
            <View style={styles.pillBadge}>
              <Text style={styles.pillText}>★  PURPOSE-BUILT FOR SCHOOLS, PU COLLEGES, HOSTELS & MESS</Text>
            </View>
            <Text style={styles.heroTitle}>
              One Smart QR Pass.{'\n'}
              <Text style={{ color: '#2DD4BF' }}>Every Gate, Class & Meal.</Text>
            </Text>
            <Text style={styles.heroSub}>
              Replace paper registers and buddy-punching with sub-second QR attendance, classroom roll confirmation, approved gate passes, hostel curfew logs, and mess meal verification — isolated per campus and built to work even offline.
            </Text>

            <View style={styles.ctaRow}>
              <Pressable onPress={() => router.push('/demo' as any)} style={styles.ctaPrimary}>
                <Text style={styles.ctaPrimaryText}>{site.hero_cta_label} →</Text>
              </Pressable>
              <Pressable onPress={() => router.push('/plans' as any)} style={styles.ctaGold}>
                <Text style={styles.ctaGoldText}>Compare Plans</Text>
              </Pressable>
              <Pressable onPress={() => router.push('/login' as any)} style={styles.ctaOutline}>
                <Text style={styles.ctaOutlineText}>Organization Login</Text>
              </Pressable>
            </View>

            <View style={styles.trustRow}>
              <Text style={styles.trustChip}>✓ PostgreSQL RLS Multi-Tenant</Text>
              <Text style={styles.trustChip}>✓ Offline-First Queue</Text>
              <Text style={styles.trustChip}>✓ Signed Zero-PII QR</Text>
              <Text style={styles.trustChip}>✓ Web + Mobile App</Text>
              {(site.custom_fields ?? [])
                .filter((cf) => cf.placement === 'HERO' && cf.is_active !== false)
                .map((cf) => (
                  <Text key={cf.key} style={[styles.trustChip, { color: '#FCD34D' }]}>
                    ★ {cf.label}: {cf.value}
                  </Text>
                ))}
            </View>
          </View>

          <View style={styles.heroRight}>
            {/* Realistic Student QR ID Badge Preview */}
            <View style={styles.idCard}>
              <View style={styles.idTop}>
                <View>
                  <Text style={{ color: '#FCD34D', fontSize: 10, fontWeight: '900', letterSpacing: 1.2 }}>
                    SAMPLE CAMPUS QR ID
                  </Text>
                  <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '900', marginTop: 1 }}>
                    Your Branded Campus Card
                  </Text>
                </View>
                <View style={styles.signedBadge}>
                  <Text style={{ color: '#0A192F', fontSize: 10, fontWeight: '900' }}>SIGNED QR</Text>
                </View>
              </View>
              <View style={styles.idBody}>
                <View style={styles.avatarBox}>
                  <Text style={{ fontSize: 24 }}>🎓</Text>
                  <Text style={{ color: '#475569', fontSize: 9, fontWeight: '800', marginTop: 2 }}>PHOTO CHECK</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: '#0F2747', fontWeight: '900', fontSize: 15 }}>Student / Staff Pass</Text>
                  <Text style={{ color: '#475569', fontSize: 12, marginTop: 2 }}>School · Hostel · Mess Enabled</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                    <View style={[styles.miniTag, { backgroundColor: '#CCFBF1' }]}>
                      <Text style={{ color: '#0F766E', fontSize: 10, fontWeight: '800' }}>GATE</Text>
                    </View>
                    <View style={[styles.miniTag, { backgroundColor: '#E0E7FF' }]}>
                      <Text style={{ color: '#3730A3', fontSize: 10, fontWeight: '800' }}>CLASS</Text>
                    </View>
                    <View style={[styles.miniTag, { backgroundColor: '#FEF3C7' }]}>
                      <Text style={{ color: '#92400E', fontSize: 10, fontWeight: '800' }}>MESS</Text>
                    </View>
                  </View>
                </View>
                <View style={styles.qrFrame}>
                  <View style={styles.qrGrid}>
                    {QR_PATTERN.map((bit, i) => (
                      <View key={i} style={{ width: 6, height: 6, backgroundColor: bit ? '#0F2747' : '#FFFFFF' }} />
                    ))}
                  </View>
                  <Text style={{ fontSize: 7, fontWeight: '800', color: '#64748B', marginTop: 2 }}>ZERO PII</Text>
                </View>
              </View>
            </View>

            {/* Live Scanner Result States */}
            <View style={styles.mockCard}>
              <View style={styles.mockTop}>
                <Text style={{ color: '#5EEAD4', fontSize: 11, fontWeight: '800', letterSpacing: 1 }}>
                  LIVE GATE RESULT STATES
                </Text>
                <View style={{ backgroundColor: '#16A34A', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }}>
                  <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '800' }}>● COLOUR + SOUND</Text>
                </View>
              </View>
              <View style={[styles.scanRow, { backgroundColor: '#DCFCE7', borderColor: '#16A34A' }]}>
                <Text style={{ fontSize: 18 }}>✅</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: '#166534', fontSize: 13 }}>VALID — ON-TIME ENTRY</Text>
                  <Text style={{ color: '#15803D', fontSize: 11 }}>07:48 AM · Gate 1 · Photo Verified</Text>
                </View>
              </View>
              <View style={[styles.scanRow, { backgroundColor: '#FFEDD5', borderColor: '#EA580C' }]}>
                <Text style={{ fontSize: 18 }}>⚠️</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: '#9A3412', fontSize: 13 }}>LATE — FLAGGED & NOTIFIED</Text>
                  <Text style={{ color: '#C2410C', fontSize: 11 }}>08:14 AM · After configured cutoff</Text>
                </View>
              </View>
              <View style={[styles.scanRow, { backgroundColor: '#FEE2E2', borderColor: '#DC2626', marginBottom: 0 }]}>
                <Text style={{ fontSize: 18 }}>⛔</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', color: '#991B1B', fontSize: 13 }}>BLOCKED — PASS REQUIRED</Text>
                  <Text style={{ color: '#B91C1C', fontSize: 11 }}>No duplicate mess meal or unapproved exit</Text>
                </View>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* 2. Campus Units Strip */}
      <View style={styles.unitsStrip}>
        {CAMPUS_UNITS.map((u) => (
          <View key={u.label} style={[styles.unitChip, { borderColor: `${u.color}44` }]}>
            <Text style={{ fontSize: 16 }}>{u.icon}</Text>
            <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>{u.label}</Text>
          </View>
        ))}
      </View>

      {/* 3. Interactive Role Showcase (ALL 7 ROLES) */}
      <View style={styles.section}>
        <Text style={styles.sectionEyebrow}>DESIGNED FOR EVERY ROLE ON CAMPUS</Text>
        <Text style={styles.sectionTitle}>Pick a Role to See Its Exact Workspace</Text>
        <Text style={styles.sectionSub}>
          Each campus configures its own permissions, screens, and web/mobile access — no hardcoded rigid roles.
        </Text>

        <View style={styles.roleTabRow}>
          {ROLE_SHOWCASE.map((r) => {
            const active = r.key === activeRole.key;
            return (
              <Pressable
                key={r.key}
                onPress={() => setActiveRoleKey(r.key)}
                style={[
                  styles.roleTab,
                  active && { backgroundColor: r.color, borderColor: r.color }
                ]}
              >
                <Text style={{ fontSize: 15 }}>{r.icon}</Text>
                <Text style={{ fontSize: 13, fontWeight: '800', color: active ? '#FFFFFF' : '#0F2747' }}>
                  {r.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.rolePanel, { borderTopColor: activeRole.color }]}>
          <View style={{ flex: 1.25, minWidth: 240 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
              <View style={[styles.roleIconBig, { backgroundColor: `${activeRole.color}18` }]}>
                <Text style={{ fontSize: 26 }}>{activeRole.icon}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 22, fontWeight: '900', color: activeRole.color }}>{activeRole.label}</Text>
                <Text style={{ fontSize: 12, fontWeight: '800', color: activeRole.accent }}>{activeRole.platform}</Text>
              </View>
            </View>
            <Text style={{ fontSize: 15, color: '#334155', lineHeight: 23, marginBottom: 14 }}>
              {activeRole.tagline}
            </Text>
            <View style={{ gap: 9 }}>
              {activeRole.highlights.map((h) => (
                <View key={h} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                  <Text style={{ color: activeRole.accent, fontWeight: '900', fontSize: 15 }}>✓</Text>
                  <Text style={{ color: '#1E293B', fontSize: 14, flex: 1, lineHeight: 20 }}>{h}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={styles.roleMockWrap}>
            <View style={[styles.roleMockHeader, { backgroundColor: activeRole.color }]}>
              <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>{activeRole.mockTitle}</Text>
              <Text style={{ color: '#FCD34D', fontWeight: '800', fontSize: 10 }}>PREVIEW</Text>
            </View>
            <View style={{ padding: 14, gap: 10 }}>
              {activeRole.mockRows.map((row) => (
                <View key={row.badge} style={styles.roleMockRow}>
                  <View style={[styles.roleMockBadge, { backgroundColor: row.tone }]}>
                    <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '900' }}>{row.badge}</Text>
                  </View>
                  <Text style={{ color: '#0F172A', fontSize: 13, fontWeight: '600', flex: 1 }}>{row.text}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      </View>

      {/* 4. A Day on Campus Timeline */}
      <View style={[styles.section, { backgroundColor: '#FFFFFF' }]}>
        <Text style={styles.sectionEyebrow}>A REAL DAY ON CAMPUS</Text>
        <Text style={styles.sectionTitle}>Automated From First Bell to Evening Curfew</Text>
        <Text style={styles.sectionSub}>
          Example schedule — every cutoff, holiday rule, and meal window is configured per campus unit in Timings & Rules.
        </Text>
        <View style={styles.grid3}>
          {CAMPUS_DAY_TIMELINE.map((t) => (
            <View key={t.time} style={[styles.timelineCard, { borderLeftColor: t.color }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <Text style={{ fontSize: 14, fontWeight: '900', color: t.color }}>{t.time}</Text>
                <View style={{ backgroundColor: `${t.color}18`, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }}>
                  <Text style={{ fontSize: 10, fontWeight: '900', color: t.color }}>{t.tag}</Text>
                </View>
              </View>
              <Text style={styles.cardTitle}>{t.title}</Text>
              <Text style={styles.cardDesc}>{t.desc}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 5. Architecture & Security Pillars */}
      <View style={styles.section}>
        <Text style={styles.sectionEyebrow}>PRODUCTION-GRADE FOUNDATION</Text>
        <Text style={styles.sectionTitle}>Built for Reliability, Privacy & Multi-Campus Scale</Text>
        <View style={styles.grid3}>
          {CORE_PILLARS.map((f) => (
            <View key={f.title} style={styles.featureCard}>
              <View style={[styles.featIcon, { backgroundColor: `${f.color}16` }]}>
                <Text style={{ fontSize: 22 }}>{f.icon}</Text>
              </View>
              <Text style={styles.cardTitle}>{f.title}</Text>
              <Text style={styles.cardDesc}>{f.desc}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 6. Rich Bottom CTA */}
      <View style={styles.bottomCta}>
        <Text style={{ color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.5, marginBottom: 8 }}>
          ONBOARDED SECURELY BY OUR PLATFORM TEAM
        </Text>
        <Text style={{ color: '#FFFFFF', fontSize: 32, fontWeight: '900', textAlign: 'center', maxWidth: 740 }}>
          Ready to Bring Smart QR Safety to Your Campus?
        </Text>
        <Text style={{ color: '#CBD5E1', fontSize: 15, textAlign: 'center', marginTop: 10, maxWidth: 640, lineHeight: 23 }}>
          We set up your organization portal, branding, plan, Product SKU, and one-time Admin credentials — so your staff can go live without manual guesswork.
        </Text>
        <View style={[styles.ctaRow, { justifyContent: 'center', marginTop: 24 }]}>
          <Pressable onPress={() => router.push('/demo' as any)} style={styles.ctaPrimary}>
            <Text style={styles.ctaPrimaryText}>Schedule Live Walkthrough →</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/enquiry' as any)} style={styles.ctaGold}>
            <Text style={styles.ctaGoldText}>Submit Campus Enquiry</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/plans' as any)} style={styles.ctaOutline}>
            <Text style={styles.ctaOutlineText}>View Plans</Text>
          </Pressable>
        </View>
      </View>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  hero: { width: '100%', backgroundColor: '#0A192F', paddingHorizontal: 24, paddingVertical: 38 },
  heroInner: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 24 },
  heroLeft: { flex: 1.2, minWidth: 260 },
  heroRight: { flex: 1, minWidth: 260, maxWidth: 500, gap: 14 },
  pillBadge: { alignSelf: 'flex-start', backgroundColor: '#132640', borderWidth: 1, borderColor: '#2DD4BF66', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, marginBottom: 14 },
  pillText: { color: '#FCD34D', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  heroTitle: { color: '#FFFFFF', fontSize: 34, fontWeight: '900', lineHeight: 42 },
  heroSub: { color: '#CBD5E1', fontSize: 15, marginTop: 12, lineHeight: 24, maxWidth: 600 },
  ctaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 24 },
  ctaPrimary: { backgroundColor: '#0D9488', paddingHorizontal: 24, paddingVertical: 14, borderRadius: 10 },
  ctaPrimaryText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  ctaGold: { backgroundColor: '#D97706', paddingHorizontal: 22, paddingVertical: 14, borderRadius: 10 },
  ctaGoldText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  ctaOutline: { borderWidth: 1.5, borderColor: '#94A3B8', paddingHorizontal: 22, paddingVertical: 14, borderRadius: 10 },
  ctaOutlineText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  trustRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 22 },
  trustChip: { color: '#5EEAD4', fontSize: 12, fontWeight: '700' },

  idCard: { backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden', borderWidth: 2, borderColor: '#D97706' },
  idTop: { backgroundColor: '#0F2747', paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  signedBadge: { backgroundColor: '#FCD34D', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  idBody: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  avatarBox: { width: 58, height: 68, borderRadius: 10, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  miniTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4 },
  qrFrame: { padding: 6, borderRadius: 8, borderWidth: 1.5, borderColor: '#0F2747', alignItems: 'center', backgroundColor: '#FFFFFF' },
  qrGrid: { width: 42, height: 42, flexDirection: 'row', flexWrap: 'wrap' },

  mockCard: { backgroundColor: '#112240', borderRadius: 14, padding: 16, borderWidth: 1.5, borderColor: '#1E3A5F' },
  mockTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  scanRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1.5, marginBottom: 8 },

  unitsStrip: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8
  },
  unitChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, backgroundColor: '#F8FAFC' },

  section: { width: '100%', paddingHorizontal: 16, paddingVertical: 34 },
  sectionEyebrow: { fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1.5, textAlign: 'center', marginBottom: 6 },
  sectionTitle: { fontSize: 24, fontWeight: '900', color: '#0F2747', textAlign: 'center' },
  sectionSub: { fontSize: 13.5, color: '#475569', textAlign: 'center', maxWidth: 680, alignSelf: 'center', marginTop: 8, marginBottom: 20, lineHeight: 20 },

  roleTabRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginBottom: 18 },
  roleTab: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  rolePanel: { width: '100%', backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderTopWidth: 5, borderColor: '#CBD5E1', padding: 18, flexDirection: 'row', flexWrap: 'wrap', gap: 18, alignItems: 'center' },
  roleIconBig: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  roleMockWrap: { flex: 1, minWidth: 250, borderRadius: 12, borderWidth: 1, borderColor: '#CBD5E1', overflow: 'hidden', backgroundColor: '#F8FAFC' },
  roleMockHeader: { paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  roleMockRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' },
  roleMockBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, minWidth: 74, alignItems: 'center' },

  grid3: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  timelineCard: { flex: 1, minWidth: 240, backgroundColor: '#F8FAFC', borderRadius: 12, borderWidth: 1, borderLeftWidth: 5, borderColor: '#E2E8F0', padding: 18 },
  featureCard: { flex: 1, minWidth: 240, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 18, borderWidth: 1, borderColor: '#CBD5E1' },
  featIcon: { width: 46, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  cardTitle: { fontSize: 17, fontWeight: '800', color: '#0F172A', marginBottom: 6 },
  cardDesc: { fontSize: 14, color: '#475569', lineHeight: 21 },
  bottomCta: { width: '100%', backgroundColor: '#0A192F', paddingHorizontal: 18, paddingVertical: 42, alignItems: 'center' }
});
