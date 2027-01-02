import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { apiRequest, API_BASE_URL } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { SuperFlowGuide } from '@/components/SuperFlowGuide';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatBillingCycle, formatDate, formatNumber, formatStatusLabel, plural } from '@/utils/format';

const STATUS_OPTS = [
  { key: 'ALL', label: 'All' },
  { key: 'ACTIVE', label: 'Active (Paid)' },
  { key: 'FREE_TRIAL', label: 'Free Trial (₹0)' },
  { key: 'PAYMENT_PENDING', label: 'Payment Pending' },
  { key: 'OVERDUE', label: 'Overdue' },
  { key: 'HOLD', label: 'Hold' },
  { key: 'SUSPENDED', label: 'Suspended' },
  { key: 'EXPIRED', label: 'Expired' }
];

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function printSnapshotDocument(snapshot: any): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || !snapshot) return;

  const org = snapshot.organization ?? {};
  const sub = snapshot.subscription;
  const limits = sub?.limits_snapshot ?? {};
  const statusColor = org.status === 'ACTIVE' ? '#166534' : org.status === 'TRIAL' ? '#C2410C' : '#991B1B';
  const statusBg = org.status === 'ACTIVE' ? '#DCFCE7' : org.status === 'TRIAL' ? '#FFEDD5' : '#FEE2E2';
  const billingCycle = formatBillingCycle(sub?.billing_cycle, sub?.starts_at, sub?.expires_at);
  const priceInr = sub ? formatNumber(Math.round(Number(sub.price_paise ?? 0) / 100)) : '0';

  const institutionsHtml = (snapshot.institutions ?? [])
    .map(
      (inst: any) =>
        `<li><strong>${escapeHtml(inst.name)}</strong> (${escapeHtml(String(inst.unit_type ?? '').replace('_', ' '))}) — Code: <code>${escapeHtml(inst.code)}</code></li>`
    )
    .join('');

  const adminsHtml = (snapshot.admins ?? [])
    .map(
      (adm: any) =>
        `<li><strong>${escapeHtml(adm.full_name)}</strong> — ${escapeHtml(adm.email ?? adm.username)}${
          adm.must_change_password ? ' <em>(Pending first-login password change)</em>' : ''
        }</li>`
    )
    .join('');

  const entitlementsHtml = Object.entries(snapshot.entitlements ?? {})
    .map(
      ([, v]: [string, any]) =>
        `<span class="chip ${v.enabled ? 'chip-on' : 'chip-off'}">${v.enabled ? '✓' : '✕'} ${escapeHtml(v.name)}</span>`
    )
    .join('');

  const invoicesHtml =
    (snapshot.recentInvoices ?? []).length === 0
      ? '<p class="line">No invoices issued yet.</p>'
      : `<ul>${(snapshot.recentInvoices ?? [])
          .map(
            (inv: any) =>
              `<li><strong>${escapeHtml(inv.invoice_number)}</strong> — ₹${formatNumber(Math.round(Number(inv.amount_paise ?? 0) / 100))} · ${escapeHtml(formatStatusLabel(inv.status))} · Due ${escapeHtml(formatDate(inv.due_date))}</li>`
          )
          .join('')}</ul>`;

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(org.display_name)} — Organization Summary Snapshot</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0F172A;
      background: #FFFFFF;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 12px;
      margin-bottom: 16px;
      border-bottom: 2px solid #0F2747;
    }
    .kicker {
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 1.4px;
      color: #0D9488;
      text-transform: uppercase;
    }
    h1 {
      font-size: 22px;
      font-weight: 900;
      color: #0F2747;
      margin: 4px 0 3px;
    }
    .meta {
      font-size: 12px;
      color: #64748B;
      margin: 0;
    }
    .status-badge {
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 800;
      color: ${statusColor};
      background: ${statusBg};
      border: 1px solid ${statusColor}33;
      white-space: nowrap;
    }
    .section {
      margin-bottom: 14px;
      padding-bottom: 12px;
      border-bottom: 1px solid #E2E8F0;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .section:last-child { border-bottom: none; }
    h2 {
      font-size: 12px;
      font-weight: 800;
      color: #0F2747;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      margin: 0 0 6px;
    }
    .line {
      font-size: 12.5px;
      line-height: 1.55;
      color: #1E293B;
      margin: 2px 0;
    }
    ul {
      margin: 4px 0 0;
      padding-left: 18px;
    }
    li {
      font-size: 12.5px;
      line-height: 1.55;
      color: #1E293B;
      margin-bottom: 2px;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      background: #F1F5F9;
      padding: 1px 4px;
      border-radius: 4px;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }
    .chip {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid #CBD5E1;
    }
    .chip-on {
      color: #166534;
      background: #DCFCE7;
      border-color: #86EFAC;
    }
    .chip-off {
      color: #475569;
      background: #F1F5F9;
      border-color: #CBD5E1;
    }
  </style>
</head>
<body>
  <div class="doc-header">
    <div>
      <div class="kicker">Organization Summary Snapshot</div>
      <h1>${escapeHtml(org.display_name)}</h1>
      <p class="meta">Portal: /${escapeHtml(org.slug)}/portal · Generated ${escapeHtml(formatDate(snapshot.generatedAt))}</p>
    </div>
    <span class="status-badge">${escapeHtml(formatStatusLabel(org.status))}</span>
  </div>

  <div class="section">
    <h2>1. Organization Details</h2>
    <p class="line"><strong>Legal Name:</strong> ${escapeHtml(org.legal_name)}</p>
    <p class="line"><strong>Contact Email:</strong> ${escapeHtml(org.primary_contact_email)}</p>
    <p class="line"><strong>Contact Phone:</strong> ${escapeHtml(org.primary_contact_phone || '—')}</p>
    <p class="line"><strong>Workspace Slug:</strong> ${escapeHtml(org.slug)}</p>
  </div>

  <div class="section">
    <h2>2. Subscription &amp; Billing</h2>
    <p class="line"><strong>Plan:</strong> ${escapeHtml(sub?.plan_name ?? 'None')} (${escapeHtml(sub?.plan_code ?? '—')})</p>
    <p class="line"><strong>Billing Cycle:</strong> ${escapeHtml(billingCycle)} · <strong>Price:</strong> ₹${priceInr}</p>
    <p class="line"><strong>Subscription Status:</strong> ${escapeHtml(formatStatusLabel(sub?.status))} · <strong>Renewal / Expiry:</strong> ${escapeHtml(formatDate(sub?.expires_at))}</p>
    <p class="line"><strong>Plan Limits:</strong> Students ${limits.max_students != null ? formatNumber(limits.max_students) : '—'} · Staff ${limits.max_staff != null ? formatNumber(limits.max_staff) : '—'} · Devices ${limits.max_devices != null ? formatNumber(limits.max_devices) : '—'} · Units ${limits.max_institutions != null ? formatNumber(limits.max_institutions) : '—'}</p>
  </div>

  <div class="section">
    <h2>3. Connected Institutions / Units (${(snapshot.institutions ?? []).length})</h2>
    ${institutionsHtml ? `<ul>${institutionsHtml}</ul>` : '<p class="line">No institutions added.</p>'}
  </div>

  <div class="section">
    <h2>4. Admin Accounts (${(snapshot.admins ?? []).length})</h2>
    ${adminsHtml ? `<ul>${adminsHtml}</ul>` : '<p class="line">No admin accounts found.</p>'}
  </div>

  <div class="section">
    <h2>5. Enabled Modules &amp; Features</h2>
    <div class="chips">${entitlementsHtml || '<span class="line">None</span>'}</div>
  </div>

  <div class="section">
    <h2>6. Recent Invoices (${(snapshot.recentInvoices ?? []).length})</h2>
    ${invoicesHtml}
  </div>
</body>
</html>`;

  const existing = document.getElementById('snapshot-print-frame');
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id = 'snapshot-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument ?? win?.document;
  if (!win || !doc) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    setTimeout(() => {
      iframe.remove();
    }, 500);
  };
  win.addEventListener?.('afterprint', cleanup, { once: true });
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      setTimeout(() => iframe.remove(), 60_000);
    }
  }, 150);
}

export default function SuperOrganizationsConsole() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    onboard?: string;
    org?: string;
    name?: string;
    email?: string;
    phone?: string;
    plan?: string;
  }>();
  const { accessToken } = useAuth();
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const isPhone = width < 640;

  const [kpis, setKpis] = useState<any>(null);
  const [orgs, setOrgs] = useState<any[]>([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [moduleFilter, setModuleFilter] = useState<'all' | 'web' | 'phone'>('all');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Plan Upgrade/Downgrade Analytics & Super Admin Takeout Backup
  const [planChanges, setPlanChanges] = useState<{ summary: any; items: any[] }>({ summary: null, items: [] });
  const [takeoutFrom, setTakeoutFrom] = useState('2024-01-01');
  const [takeoutTo, setTakeoutTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [takeoutFullHistory, setTakeoutFullHistory] = useState(true);
  const [takeoutTenantId, setTakeoutTenantId] = useState<string>('ALL');
  const [exportingTakeout, setExportingTakeout] = useState(false);

  const downloadSuperTakeout = async (format: 'json' | 'zip' | 'csv') => {
    setExportingTakeout(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        from: takeoutFrom,
        to: takeoutTo,
        fullHistory: String(takeoutFullHistory),
        format
      });
      if (takeoutTenantId !== 'ALL') qs.set('tenantId', takeoutTenantId);
      const res = await fetch(`${API_BASE_URL}/api/v1/super/takeout?${qs.toString()}`, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? `Takeout failed (${res.status})`);
      }
      const blob = await res.blob();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = `onesmartid-takeout-${takeoutFullHistory ? 'full' : `${takeoutFrom}-to-${takeoutTo}`}.${format}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
      }
      setToast(`Downloaded complete ${format.toUpperCase()} Takeout Archive (26 sections, secrets redacted)!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setExportingTakeout(false);
    }
  };

  // Bell notifications
  const [showBell, setShowBell] = useState(false);
  const [notifs, setNotifs] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  // Selection & bulk hold state
  const [selectedOrgIds, setSelectedOrgIds] = useState<Set<string>>(new Set());
  const [showBulkHoldPanel, setShowBulkHoldPanel] = useState(false);
  const [bulkHoldReason, setBulkHoldReason] = useState('Overdue payment');
  const [forceNonOverdueHold, setForceNonOverdueHold] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Modals / panels
  const [snapshot, setSnapshot] = useState<any | null>(null);
  const [usageModal, setUsageModal] = useState<{ org: any; usage: any } | null>(null);
  const [holdTarget, setHoldTarget] = useState<any | null>(null);
  const [holdReason, setHoldReason] = useState('');
  const [chargeTarget, setChargeTarget] = useState<any | null>(null);
  const [chargeAmount, setChargeAmount] = useState<number | null>(null);
  const [chargeDue, setChargeDue] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 15);
    return d.toISOString().slice(0, 10);
  });
  const [paidTarget, setPaidTarget] = useState<any | null>(null);
  const [paidAmount, setPaidAmount] = useState<number | null>(null);
  const [paidRef, setPaidRef] = useState('');
  const [paidDate, setPaidDate] = useState(new Date().toISOString().slice(0, 10));
  const [payLinkModal, setPayLinkModal] = useState<{
    orgName: string;
    invoiceNumber: string;
    amountInr: number;
    paymentUrl: string;
    status: string;
  } | null>(null);
  const [allTenants, setAllTenants] = useState<{ id: string; slug: string; display_name: string; status: string }[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');
  const [deletingOrg, setDeletingOrg] = useState(false);

  const loadAll = useCallback(async (page = 1) => {
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '20',
        status: statusFilter,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(moduleFilter !== 'all' ? { module: moduleFilter } : {})
      });
      const [k, o, n, pc, allT] = await Promise.all([
        apiRequest<any>('/api/v1/super/kpis'),
        apiRequest<any>(`/api/v1/super/organizations?${qs.toString()}`),
        apiRequest<any>('/api/v1/super/notifications'),
        apiRequest<any>('/api/v1/super/plan-changes').catch(() => ({ summary: null, items: [] })),
        apiRequest<any>('/api/v1/super/tenants').catch(() => ({ items: [] }))
      ]);
      setKpis(k);
      setOrgs(o.items);
      setPagination(o.pagination);
      setNotifs(n.items);
      setUnreadCount(n.unreadCount);
      setPlanChanges({ summary: pc.summary ?? null, items: pc.items ?? [] });
      setAllTenants(allT.items ?? []);
      setSelectedOrgIds((prev) => {
        const visibleIds = new Set((o.items ?? []).map((item: any) => String(item.id)));
        const next = new Set<string>();
        for (const id of prev) {
          if (visibleIds.has(id)) next.add(id);
        }
        return next;
      });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, moduleFilter]);

  // Preserve backward compatibility for ?onboard=1 bookmarks by redirecting to the dedicated page
  useEffect(() => {
    if (params.onboard === '1') {
      const qs = new URLSearchParams();
      if (params.org) qs.set('org', String(params.org));
      if (params.name) qs.set('name', String(params.name));
      if (params.email) qs.set('email', String(params.email));
      if (params.phone) qs.set('phone', String(params.phone));
      if (params.plan) qs.set('plan', String(params.plan));
      const suffix = qs.toString();
      router.replace((suffix ? `/super/onboard?${suffix}` : '/super/onboard') as any);
    }
  }, [params.onboard, params.org, params.name, params.email, params.phone, params.plan, router]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll(1);
    }, 200);
    return () => clearTimeout(t);
  }, [loadAll]);

  const visibleOrgIds = orgs.map((o) => String(o.id));
  const selectedVisibleCount = visibleOrgIds.filter((id) => selectedOrgIds.has(id)).length;
  const allVisibleSelected = visibleOrgIds.length > 0 && selectedVisibleCount === visibleOrgIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;
  const selectedOrgs = orgs.filter((o) => selectedOrgIds.has(String(o.id)));
  const selectedOverdueOrgs = selectedOrgs.filter((o) => Boolean(o.is_overdue_eligible) && o.status !== 'HOLD' && o.status !== 'SUSPENDED');
  const selectedNonOverdueOrgs = selectedOrgs.filter((o) => !o.is_overdue_eligible && o.status !== 'HOLD' && o.status !== 'SUSPENDED');
  const selectedAlreadyHeldOrgs = selectedOrgs.filter((o) => o.status === 'HOLD' || o.status === 'SUSPENDED');
  const selectedNonHeldOrgs = selectedOrgs.filter((o) => o.status !== 'HOLD' && o.status !== 'SUSPENDED');

  const toggleSelectOrg = (id: string) => {
    setSelectedOrgIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedOrgIds((prev) => {
        const next = new Set(prev);
        for (const id of visibleOrgIds) next.delete(id);
        return next;
      });
    } else {
      setSelectedOrgIds((prev) => {
        const next = new Set(prev);
        for (const id of visibleOrgIds) next.add(id);
        return next;
      });
    }
  };

  const openBulkHold = () => {
    setErr(null);
    if (selectedOrgIds.size === 0) {
      setToast('Select at least one organization checkbox first to apply overdue holds.');
      return;
    }
    setBulkHoldReason((cur) => cur.trim() || 'Overdue payment');
    setForceNonOverdueHold(false);
    setShowBulkHoldPanel(true);
  };

  const confirmBulkHold = async () => {
    const cleanReason = bulkHoldReason.trim();
    if (!cleanReason || cleanReason.length < 3) {
      setErr('Enter a reason for the hold (minimum 3 characters).');
      return;
    }
    const targetIds = selectedOrgs.map((o) => String(o.id));
    if (!targetIds.length) {
      setShowBulkHoldPanel(false);
      return;
    }
    setBulkBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/super/organizations/apply-overdue-holds', {
        method: 'POST',
        body: JSON.stringify({
          orgIds: targetIds,
          reason: cleanReason,
          onlyOverdue: !forceNonOverdueHold
        })
      });
      const skipped = res.skippedNonOverdue?.length ?? 0;
      if (res.heldCount > 0) {
        setToast(
          skipped > 0
            ? `Applied hold to ${plural(res.heldCount, 'organization')} (${skipped} non-overdue skipped)`
            : `Applied hold to ${plural(res.heldCount, 'organization')}`
        );
      } else {
        setToast(
          skipped > 0
            ? `0 overdue holds applied — ${skipped} selected org(s) are not overdue. Enable override to force hold.`
            : 'No eligible organizations required a hold.'
        );
      }
      setShowBulkHoldPanel(false);
      setSelectedOrgIds(new Set());
      setForceNonOverdueHold(false);
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulkResume = async () => {
    const heldIds = selectedAlreadyHeldOrgs.map((o) => String(o.id));
    if (!heldIds.length) return;
    setBulkBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/super/organizations/bulk-resume', {
        method: 'POST',
        body: JSON.stringify({ orgIds: heldIds })
      });
      setToast(`Resumed ${plural(res.resumedCount ?? heldIds.length, 'organization')} back to Active!`);
      setSelectedOrgIds(new Set());
      setShowBulkHoldPanel(false);
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmDeleteOrg = async () => {
    if (!deleteTarget) return;
    if (deleteConfirmSlug.trim().toLowerCase() !== String(deleteTarget.slug).toLowerCase()) {
      setErr(`Type "${deleteTarget.slug}" exactly to permanently delete this organization.`);
      return;
    }
    setDeletingOrg(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/tenants/${deleteTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirm_slug: deleteConfirmSlug.trim() })
      });
      setToast(`Permanently deleted "${deleteTarget.display_name}" (${deleteTarget.slug}).`);
      if (takeoutTenantId === deleteTarget.id) setTakeoutTenantId('ALL');
      setDeleteTarget(null);
      setDeleteConfirmSlug('');
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setDeletingOrg(false);
    }
  };

  const confirmHold = async () => {
    if (!holdTarget || !holdReason.trim()) return;
    try {
      await apiRequest(`/api/v1/super/organizations/${holdTarget.id}/hold`, {
        method: 'POST',
        body: JSON.stringify({ reason: holdReason.trim() })
      });
      setToast(`Held ${holdTarget.display_name}`);
      setHoldTarget(null);
      setHoldReason('');
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const resumeOrg = async (org: any) => {
    try {
      await apiRequest(`/api/v1/super/organizations/${org.id}/resume`, { method: 'POST' });
      setToast(`Resumed ${org.display_name}`);
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const handleExportCsv = async (org: any) => {
    setErr(null);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/super/organizations/${org.id}/export`, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? `Export failed (${res.status})`);
      }
      const csvText = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `org-${org.slug}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
      setToast(`Exported org-${org.slug}.csv`);
    } catch (e: any) {
      setErr(e.message ?? 'Export failed');
    }
  };

  const openSnapshot = async (org: any) => {
    try {
      const data = await apiRequest(`/api/v1/super/organizations/${org.id}/snapshot`);
      setSnapshot(data);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const openUsage = async (org: any) => {
    try {
      const data = await apiRequest(`/api/v1/super/organizations/${org.id}/usage`);
      setUsageModal({ org, usage: data });
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const submitCharge = async () => {
    if (!chargeTarget) return;
    try {
      const inv = await apiRequest<any>(`/api/v1/super/organizations/${chargeTarget.id}/charge`, {
        method: 'POST',
        body: JSON.stringify({ amount_inr: chargeAmount ?? 0, due_date: chargeDue })
      });
      const urlPath = inv.payment_url || (inv.payment_link_token ? `/pay?token=${inv.payment_link_token}` : null);
      setToast(`Invoice ${inv.invoice_number} created`);
      if (urlPath) {
        setPayLinkModal({
          orgName: chargeTarget.display_name,
          invoiceNumber: inv.invoice_number,
          amountInr: Math.round(Number(inv.amount_paise ?? (chargeAmount ?? 0) * 100) / 100),
          paymentUrl: urlPath,
          status: inv.status || 'ISSUED'
        });
      }
      setChargeTarget(null);
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const openOrCreatePayLink = async (org: any) => {
    setErr(null);
    try {
      const inv = await apiRequest<any>(`/api/v1/super/organizations/${org.id}/payment-link`, {
        method: 'POST',
        body: '{}'
      });
      const urlPath = inv.payment_url || `/pay?token=${inv.payment_link_token}`;
      setPayLinkModal({
        orgName: org.display_name,
        invoiceNumber: inv.invoice_number,
        amountInr: Math.round(Number(inv.amount_paise ?? 0) / 100),
        paymentUrl: urlPath,
        status: inv.status || 'ISSUED'
      });
    } catch (e: any) {
      setErr(e.message || 'Could not generate payment link');
    }
  };

  const submitMarkPaid = async () => {
    if (!paidTarget || !paidRef.trim()) return;
    try {
      await apiRequest(`/api/v1/super/organizations/${paidTarget.id}/mark-paid`, {
        method: 'POST',
        body: JSON.stringify({
          amount_inr: paidAmount ?? 0,
          reference_number: paidRef.trim(),
          payment_method: 'BANK_TRANSFER',
          paid_on: paidDate
        })
      });
      setToast(`Marked ${paidTarget.display_name} as PAID`);
      setPaidTarget(null);
      setPaidRef('');
      await loadAll(pagination.page);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const markAllNotifsRead = async () => {
    await apiRequest('/api/v1/super/notifications/mark-read', { method: 'POST', body: '{}' });
    setUnreadCount(0);
    setNotifs((cur) => cur.map((n) => ({ ...n, is_read: true })));
  };

  const headerRight = (
    <View style={[styles.headerRightWrap, isPhone && { width: '100%' }]}>
      <View style={[styles.topSearchWrap, isPhone && { width: '100%', minWidth: 0, maxWidth: '100%' }]}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search organizations (name, slug, email)..."
          placeholderTextColor="#64748B"
          style={styles.topSearchInput}
          testID="org-search-input"
        />
        {search ? (
          <Pressable onPress={() => setSearch('')} style={{ paddingHorizontal: 8, justifyContent: 'center' }}>
            <Text style={{ fontWeight: '800', color: '#64748B' }}>✕</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={[styles.headerActionRow, isPhone && { width: '100%' }]}>
        <Pressable onPress={() => setShowBell((v) => !v)} style={styles.bellBtn}>
          <Text style={{ fontWeight: '800', color: '#0F2747' }}>
            🔔{unreadCount > 0 ? ` ${formatNumber(unreadCount)}` : ''}
          </Text>
        </Pressable>
        <Button label="Refresh" variant="outline" onPress={() => loadAll(pagination.page)} />
        <Button label="+ Onboard Organization" variant="primary" onPress={() => router.push('/super/onboard' as any)} />
      </View>
    </View>
  );

  return (
    <AppShell
      title="Organizations"
      subtitle="Platform tenancy, feature packaging, and billing"
      headerRight={headerRight}
    >
      {err ? <Banner message={err} tone="error" /> : null}

      {showBell ? (
        <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: '#0F2747' }}>Notifications ({unreadCount} unread)</Text>
            <Button label="Mark all read" variant="outline" onPress={markAllNotifsRead} />
          </View>
          {notifs.length === 0 ? (
            <Text style={{ color: '#64748B' }}>No notifications yet.</Text>
          ) : (
            notifs.slice(0, 8).map((n) => (
              <View key={n.id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                <Text style={{ fontWeight: n.is_read ? '500' : '800', color: '#0F172A' }}>{n.title}</Text>
                <Text style={{ fontSize: 12, color: '#64748B' }}>{n.body}</Text>
              </View>
            ))
          )}
        </Card>
      ) : null}

      {/* 4 KPI Cards (per Reference Image 1) */}
      <View style={styles.kpiRow}>
        <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
          <Text style={styles.kpiLabel}>Active organizations</Text>
          <Text style={styles.kpiValue}>{kpis ? formatNumber(kpis.active_organizations) : '—'}</Text>
        </Card>
        <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
          <Text style={styles.kpiLabel}>Total organizations</Text>
          <Text style={styles.kpiValue}>{kpis ? formatNumber(kpis.total_organizations) : '—'}</Text>
        </Card>
        <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
          <Text style={styles.kpiLabel}>Live subscriptions</Text>
          <Text style={styles.kpiValue}>{kpis ? formatNumber(kpis.live_subscriptions) : '—'}</Text>
          {kpis ? (
            <Text style={styles.kpiSub}>
              {formatNumber(kpis.live_subscriptions)} paid active ·{' '}
              {formatNumber(kpis.trial_subscriptions ?? kpis.trial_organizations ?? 0)} trial
            </Text>
          ) : null}
        </Card>
        <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
          <Text style={styles.kpiLabel}>Overdue / Est. MRR</Text>
          <Text style={[styles.kpiValue, isPhone && { fontSize: 22 }]}>
            {kpis
              ? `${formatNumber(kpis.overdue_organizations)} · ₹${formatNumber(
                  kpis.est_monthly_revenue_inr ?? Math.round(Number(kpis.est_monthly_revenue_paise) / 100)
                )}`
              : '—'}
          </Text>
          {kpis ? (
            <Text style={styles.kpiSub}>
              {formatNumber(kpis.active_organizations)} active · ARR ₹
              {formatNumber(kpis.est_annual_revenue_inr ?? Math.round((Number(kpis.est_monthly_revenue_paise) * 12) / 100))}
              {Number(kpis.trial_organizations ?? 0) > 0
                ? ` · ${formatNumber(kpis.trial_organizations)} trial excl. (₹${formatNumber(kpis.trial_pipeline_monthly_inr ?? 0)}/mo)`
                : ''}
            </Text>
          ) : null}
        </Card>
      </View>

      {/* Plan Upgrade / Downgrade Analytics + Super Admin Workspace Takeout */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 12 }}>
        <Card style={{ flex: 1, minWidth: 260, maxWidth: '100%', borderColor: '#0D9488', borderWidth: 1.5 }}>
          <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F2747', marginBottom: 6 }}>
            Plan Upgrade / Downgrade Analytics (90 Days)
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <Badge label={`+${planChanges.summary?.upgrades ?? 0} Upgraded`} color="#16A34A" />
            <Badge label={`-${planChanges.summary?.downgrades ?? 0} Downgraded`} color="#EA580C" />
            <Badge label={`${planChanges.summary?.declines ?? 0} Trial Declined`} color="#64748B" />
            <Badge
              label={`Net MRR Δ: ₹${formatNumber(Math.round(Number(planChanges.summary?.net_mrr_delta_paise ?? 0) / 100))}/mo`}
              color="#0F2747"
            />
          </View>
          {planChanges.items.length === 0 ? (
            <Text style={{ fontSize: 12, color: '#64748B' }}>No plan changes recorded in the last 90 days yet.</Text>
          ) : (
            planChanges.items.slice(0, 4).map((ev: any) => (
              <Text key={ev.id} style={{ fontSize: 12, color: '#334155', paddingVertical: 2 }}>
                • <Text style={{ fontWeight: '800' }}>{ev.tenant_name}</Text>: {ev.from_plan_name ? `${ev.from_plan_name} → ` : ''}{ev.to_plan_name || ev.change_type} ({ev.change_type})
              </Text>
            ))
          )}
        </Card>

        <Card style={{ flex: 1, minWidth: 260, maxWidth: '100%' }}>
          <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
            Complete Org / Platform Takeout Archive (v2.0)
          </Text>
          <Text style={{ fontSize: 11.5, color: '#64748B', marginBottom: 8, lineHeight: 16 }}>
            Full Google-Takeout-style archive covering 26 sections: onboarding, billing ledger, invoices, settings, Org Fields, people, photo manifests, ID cards, attendance, roll calls, gate passes, pooled Temp IDs, enquiries &amp; audit logs. All secrets redacted.
          </Text>
          <Pressable
            onPress={() => setTakeoutFullHistory((v) => !v)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}
          >
            <View style={[styles.checkboxBox, takeoutFullHistory && styles.checkboxBoxChecked]}>
              {takeoutFullHistory ? <Text style={styles.checkboxMark}>✓</Text> : null}
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>
              Include Full Unrestricted History (from onboarding to today)
            </Text>
          </Pressable>
          {!takeoutFullHistory ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
              <View style={{ flex: 1, minWidth: 140 }}>
                <CalendarDatePickerField label="From" value={takeoutFrom} onChange={setTakeoutFrom} />
              </View>
              <View style={{ flex: 1, minWidth: 140 }}>
                <CalendarDatePickerField label="To" value={takeoutTo} onChange={setTakeoutTo} />
              </View>
            </View>
          ) : null}
          <View style={{ marginTop: 8, gap: 6 }}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>
              Select Organization ({allTenants.length || orgs.length} registered)
            </Text>
            {Platform.OS === 'web' ? (
              <select
                value={takeoutTenantId}
                onChange={(e: any) => setTakeoutTenantId(e.target.value || 'ALL')}
                aria-label="Select organization for takeout export"
                style={{
                  width: '100%',
                  maxWidth: 460,
                  height: 42,
                  paddingLeft: 12,
                  paddingRight: 12,
                  borderRadius: 8,
                  border: '1.5px solid #0D9488',
                  backgroundColor: '#FFFFFF',
                  color: '#0F172A',
                  fontSize: 13.5,
                  fontWeight: 700
                }}
              >
                <option value="ALL">All Registered Organizations ({allTenants.length || orgs.length})</option>
                {(allTenants.length > 0 ? allTenants : orgs).map((o: any) => (
                  <option key={`tk-${o.id}`} value={o.id}>
                    {o.display_name} ({o.slug}) — {o.status}
                  </option>
                ))}
              </select>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Pressable
                  onPress={() => setTakeoutTenantId('ALL')}
                  style={[styles.filterPill, takeoutTenantId === 'ALL' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: takeoutTenantId === 'ALL' ? '#FFF' : '#334155' }}>
                    All Orgs ({allTenants.length || orgs.length})
                  </Text>
                </Pressable>
                {(allTenants.length > 0 ? allTenants : orgs).map((o: any) => (
                  <Pressable
                    key={`tk-${o.id}`}
                    onPress={() => setTakeoutTenantId(o.id)}
                    style={[styles.filterPill, takeoutTenantId === o.id && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: takeoutTenantId === o.id ? '#FFF' : '#334155' }}>{o.slug}</Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <Button label="Export ZIP (Multi-CSV + Manifest)" variant="accent" loading={exportingTakeout} onPress={() => void downloadSuperTakeout('zip')} />
            <Button label="Export JSON (v2.0)" variant="primary" loading={exportingTakeout} onPress={() => void downloadSuperTakeout('json')} />
          </View>
        </Card>
      </View>

      {/* Super Admin Sequential Workflow Guide */}
      <SuperFlowGuide current="tenants" />

      {/* Organizations List Card */}
      <Card>
        <View style={styles.tableHeaderRow}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: '#0F2747' }}>
              1. Organizations ({formatNumber(pagination.total)})
            </Text>
            {selectedOrgIds.size > 0 ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Badge label={`${selectedOrgIds.size} selected`} color="#0D9488" />
                <Pressable onPress={() => { setSelectedOrgIds(new Set()); setShowBulkHoldPanel(false); }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', textDecorationLine: 'underline' }}>
                    Clear selection
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {selectedAlreadyHeldOrgs.length > 0 ? (
              <Button
                label={`Resume Selected (${selectedAlreadyHeldOrgs.length})`}
                variant="accent"
                loading={bulkBusy}
                onPress={confirmBulkResume}
              />
            ) : null}
            {selectedOrgIds.size === 0 || selectedNonHeldOrgs.length > 0 ? (
              <Button
                label={selectedNonHeldOrgs.length > 0 ? `Apply holds (${selectedNonHeldOrgs.length})` : 'Apply overdue holds'}
                variant="outline"
                onPress={openBulkHold}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.selectAllBar}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel="Select all visible organizations"
            accessibilityState={{ checked: allVisibleSelected ? true : someVisibleSelected ? 'mixed' : false }}
            onPress={toggleSelectAllVisible}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
          >
            <View
              style={[
                styles.checkboxBox,
                (allVisibleSelected || someVisibleSelected) && styles.checkboxBoxChecked
              ]}
            >
              {allVisibleSelected ? (
                <Text style={styles.checkboxMark}>✓</Text>
              ) : someVisibleSelected ? (
                <Text style={styles.checkboxMark}>–</Text>
              ) : null}
            </View>
            <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F2747' }}>
              Select all ({visibleOrgIds.length} shown)
            </Text>
          </Pressable>
          {someVisibleSelected ? (
            <Text style={{ fontSize: 11.5, color: '#64748B' }}>Partial selection</Text>
          ) : null}
        </View>

        {showBulkHoldPanel ? (
          <View style={styles.bulkHoldPanel}>
            <Text style={{ fontSize: 15, fontWeight: '800', color: '#991B1B', marginBottom: 4 }}>
              Put {plural(selectedOrgs.length, 'selected organization')} on HOLD
            </Text>
            <Text style={{ fontSize: 12.5, color: '#334155', marginBottom: 8 }}>
              Selected: {selectedOrgs.map((o) => `${o.display_name} (${formatStatusLabel(o.status)})`).join(', ')}
            </Text>
            {selectedOverdueOrgs.length > 0 ? (
              <Text style={{ fontSize: 12, color: '#991B1B', fontWeight: '700', marginBottom: 6 }}>
                • Overdue / eligible for automatic hold: {selectedOverdueOrgs.map((o) => o.display_name).join(', ')}
              </Text>
            ) : null}
            {selectedAlreadyHeldOrgs.length > 0 ? (
              <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 6 }}>
                • Already on HOLD (will be skipped): {selectedAlreadyHeldOrgs.map((o) => o.display_name).join(', ')}
              </Text>
            ) : null}
            {selectedNonOverdueOrgs.length > 0 ? (
              <View style={styles.nonOverdueWarn}>
                <Text style={{ fontSize: 12, color: '#9A3412', fontWeight: '700', marginBottom: 6 }}>
                  ⚠️ {plural(selectedNonOverdueOrgs.length, 'selected organization')} are NOT overdue (
                  {selectedNonOverdueOrgs.map((o) => `${o.display_name}: ${formatStatusLabel(o.status)}`).join(', ')}).
                </Text>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel="Force hold on non-overdue organizations"
                  accessibilityState={{ checked: forceNonOverdueHold }}
                  onPress={() => setForceNonOverdueHold((v) => !v)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
                >
                  <View style={[styles.checkboxBox, forceNonOverdueHold && { backgroundColor: '#C2410C', borderColor: '#C2410C' }]}>
                    {forceNonOverdueHold ? <Text style={styles.checkboxMark}>✓</Text> : null}
                  </View>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#7C2D12', flex: 1 }}>
                    Include non-overdue organizations and force HOLD
                  </Text>
                </Pressable>
              </View>
            ) : null}
            <FormField
              label="Reason for Hold"
              required
              value={bulkHoldReason}
              onChangeText={setBulkHoldReason}
              placeholder="e.g. Overdue payment"
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                label={`Confirm Hold (${forceNonOverdueHold ? selectedOverdueOrgs.length + selectedNonOverdueOrgs.length : selectedOverdueOrgs.length})`}
                variant="danger"
                loading={bulkBusy}
                onPress={confirmBulkHold}
              />
              <Button
                label="Cancel"
                variant="outline"
                onPress={() => {
                  setShowBulkHoldPanel(false);
                  setForceNonOverdueHold(false);
                }}
              />
            </View>
          </View>
        ) : null}

        <View style={styles.filterBar}>
          <View style={styles.filterPillsWrap}>
            {STATUS_OPTS.map((s) => (
              <Pressable
                key={s.key}
                onPress={() => setStatusFilter(s.key)}
                style={[styles.filterPill, statusFilter === s.key && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: statusFilter === s.key ? '#FFFFFF' : '#334155' }}>
                  {s.label}
                </Text>
              </Pressable>
            ))}
            {(['all', 'web', 'phone'] as const).map((m) => (
              <Pressable
                key={m}
                onPress={() => setModuleFilter(m)}
                style={[styles.filterPill, moduleFilter === m && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: moduleFilter === m ? '#FFFFFF' : '#334155' }}>
                  {m === 'all' ? 'All Modules' : m === 'web' ? 'Web App' : 'Phone App'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Button
            label="Clear filters"
            variant="outline"
            onPress={() => {
              setSearch('');
              setStatusFilter('ALL');
              setModuleFilter('all');
            }}
          />
        </View>
        <Text style={{ fontSize: 11.5, color: '#475569', marginBottom: 10 }}>
          💡 <Text style={{ fontWeight: '700', color: '#16A34A' }}>Active (Paid)</Text> = paid plan &amp; portal live ·{' '}
          <Text style={{ fontWeight: '700', color: '#7C3AED' }}>Free Trial (₹0)</Text> = complimentary trial (1st-login code) ·{' '}
          <Text style={{ fontWeight: '700', color: '#D97706' }}>Payment Pending</Text> = awaiting client checkout (/pay link) ·{' '}
          <Text style={{ fontWeight: '700', color: '#DC2626' }}>Hold</Text> = paused until Resumed or Paid.
        </Text>

        {loading ? (
          <LoadingView />
        ) : (
          <View>
            {orgs.map((org) => {
              const feats: string[] = org.feature_keys ?? [];
              const shown = feats.slice(0, 4);
              const extra = Math.max(0, feats.length - shown.length);
              const isSelected = selectedOrgIds.has(String(org.id));
              return (
                <View key={org.id} style={[styles.orgRow, isSelected && { backgroundColor: '#F0FDFA' }]}>
                  {/* Selection Checkbox */}
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={`Select ${org.display_name}`}
                    accessibilityState={{ checked: isSelected }}
                    onPress={() => toggleSelectOrg(String(org.id))}
                    hitSlop={8}
                    style={{ justifyContent: 'center', alignItems: 'center', paddingRight: 2 }}
                  >
                    <View style={[styles.checkboxBox, isSelected && styles.checkboxBoxChecked]}>
                      {isSelected ? <Text style={styles.checkboxMark}>✓</Text> : null}
                    </View>
                  </Pressable>

                  {/* Org Identity */}
                  <View style={[styles.colOrg, isPhone && { width: '100%', minWidth: 0, flexBasis: '100%' }]}>
                    {org.logo_object_key ? (
                      <Image
                        source={{ uri: `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(org.logo_object_key)}` }}
                        style={{ width: 40, height: 40, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1' }}
                        resizeMode="contain"
                      />
                    ) : (
                      <View style={styles.orgAvatar}>
                        <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 13 }}>
                          {(org.display_name || 'O').slice(0, 2).toUpperCase()}
                        </Text>
                      </View>
                    )}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 15 }}>{org.display_name}</Text>
                      <Text style={{ fontSize: 12, color: '#64748B' }}>
                        {org.slug} · {org.active_subscription?.plan_code ?? 'NO PLAN'} · {plural(org.user_count, 'user')}
                      </Text>
                    </View>
                  </View>

                  {/* Status + Admin */}
                  <View style={[styles.colMeta, isPhone && { width: '100%', minWidth: 0, flexBasis: '100%' }]}>
                    {(() => {
                      const totalPaise = Number(org.total_amount_paise ?? org.active_subscription?.price_paise ?? 0);
                      const isFreeTrial =
                        org.status === 'TRIAL' &&
                        (org.active_subscription?.plan_code === 'FREE_TRIAL' || totalPaise === 0);
                      const isPaymentPending =
                        org.status === 'ONBOARDING' || (org.status === 'TRIAL' && totalPaise > 0);
                      const statusLabel = isFreeTrial
                        ? 'Free Trial (₹0)'
                        : isPaymentPending
                          ? 'Payment Pending'
                          : org.status === 'ACTIVE'
                            ? 'Active (Paid)'
                            : formatStatusLabel(org.status);
                      const statusColor = isFreeTrial
                        ? '#7C3AED'
                        : isPaymentPending
                          ? '#D97706'
                          : org.status === 'ACTIVE'
                            ? '#16A34A'
                            : org.status === 'HOLD' || org.status === 'OVERDUE' || org.status === 'SUSPENDED'
                              ? '#DC2626'
                              : '#EA580C';
                      return (
                        <>
                          <Badge label={statusLabel} color={statusColor} />
                          {org.status === 'HOLD' && org.hold_reason ? (
                            <Text style={{ fontSize: 11, color: '#991B1B', fontWeight: '700', marginTop: 2 }} numberOfLines={1}>
                              Held: {org.hold_reason}
                            </Text>
                          ) : isPaymentPending ? (
                            <Text style={{ fontSize: 11, color: '#B45309', fontWeight: '600', marginTop: 2 }}>
                              Share Pay Link to activate
                            </Text>
                          ) : null}
                        </>
                      );
                    })()}
                    <Text style={{ fontSize: 12, color: '#334155', marginTop: 4 }}>
                      {org.admin_email ?? org.primary_contact_email}
                    </Text>
                  </View>

                  {/* Subscription */}
                  <View style={[styles.colSub, isPhone && { width: '100%', minWidth: 0, flexBasis: '100%' }]}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>
                      {org.active_subscription?.plan_name ?? 'No Plan'} ·{' '}
                      {formatBillingCycle(
                        org.active_subscription?.billing_cycle,
                        org.active_subscription?.starts_at,
                        org.active_subscription?.expires_at
                      )}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#64748B' }}>
                      {org.active_subscription?.expires_at
                        ? `Exp: ${formatDate(org.active_subscription.expires_at)}`
                        : '—'}{' '}
                      · ₹{org.active_subscription ? formatNumber(Math.round(Number(org.total_amount_paise ?? org.active_subscription.price_paise) / 100)) : '0'}
                      {Number(org.addons_total_paise ?? 0) > 0
                        ? ` (incl. +₹${formatNumber(Math.round(Number(org.addons_total_paise) / 100))} add-ons)`
                        : ''}
                    </Text>
                  </View>

                  {/* Feature Pills */}
                  <View style={[styles.colFeats, isPhone && { width: '100%', minWidth: 0, flexBasis: '100%' }]}>
                    {shown.map((fk) => (
                      <View key={fk} style={styles.featPill}>
                        <Text style={{ fontSize: 11, fontWeight: '600', color: '#0F2747' }}>{fk}</Text>
                      </View>
                    ))}
                    {extra > 0 ? (
                      <View style={[styles.featPill, { backgroundColor: '#E2E8F0' }]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155' }}>+{extra}</Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Row Actions */}
                  <View style={[styles.colActions, isPhone && { width: '100%', minWidth: 0, flexBasis: '100%', justifyContent: 'flex-start' }]}>
                    <Pressable style={styles.actBtn} onPress={() => openSnapshot(org)}>
                      <Text style={styles.actText}>Snapshot</Text>
                    </Pressable>
                    <Pressable style={styles.actBtn} onPress={() => openUsage(org)}>
                      <Text style={styles.actText}>Usage</Text>
                    </Pressable>
                    <Pressable style={styles.actBtn} onPress={() => router.push(`/super/tenants/${org.slug}` as any)}>
                      <Text style={styles.actText}>Configure</Text>
                    </Pressable>
                    <Pressable
                      style={styles.actBtn}
                      onPress={() => {
                        if (Platform.OS === 'web' && typeof window !== 'undefined') {
                          window.open(`/${org.slug}/portal`, '_blank');
                        } else {
                          router.push(`/${org.slug}/portal` as any);
                        }
                      }}
                    >
                      <Text style={styles.actText}>Go-live</Text>
                    </Pressable>
                    <Pressable style={styles.actBtn} onPress={() => handleExportCsv(org)}>
                      <Text style={styles.actText}>Export</Text>
                    </Pressable>
                    {org.status === 'HOLD' || org.status === 'SUSPENDED' ? (
                      <Pressable style={[styles.actBtn, { borderColor: '#16A34A', backgroundColor: '#DCFCE7' }]} onPress={() => resumeOrg(org)}>
                        <Text style={[styles.actText, { color: '#166534' }]}>✓ Resume</Text>
                      </Pressable>
                    ) : (
                      <Pressable
                        style={[styles.actBtn, { borderColor: '#DC2626' }]}
                        onPress={() => {
                          setHoldReason(org.hold_reason || 'Overdue payment');
                          setHoldTarget(org);
                        }}
                      >
                        <Text style={[styles.actText, { color: '#991B1B' }]}>Hold</Text>
                      </Pressable>
                    )}
                    <Pressable
                      style={styles.actBtn}
                      onPress={() => {
                        const totalPaise = Number(org.total_amount_paise ?? org.active_subscription?.price_paise ?? 0);
                        const planInr = totalPaise > 0 ? Math.round(totalPaise / 100) : null;
                        const d = new Date();
                        d.setDate(d.getDate() + 15);
                        setChargeAmount(planInr);
                        setChargeDue(d.toISOString().slice(0, 10));
                        setChargeTarget(org);
                      }}
                    >
                      <Text style={styles.actText}>Charge</Text>
                    </Pressable>
                    {Number(org.total_amount_paise ?? org.active_subscription?.price_paise ?? 0) > 0 || org.latest_invoice?.status === 'ISSUED' ? (
                      <Pressable
                        style={[styles.actBtn, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}
                        onPress={() => void openOrCreatePayLink(org)}
                      >
                        <Text style={[styles.actText, { color: '#0F766E' }]}>Pay Link</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      style={[styles.actBtn, { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                      onPress={() => {
                        const totalPaise = Number(org.total_amount_paise ?? org.active_subscription?.price_paise ?? 0);
                        const planInr = totalPaise > 0 ? Math.round(totalPaise / 100) : null;
                        setPaidAmount(planInr);
                        setPaidDate(new Date().toISOString().slice(0, 10));
                        setPaidTarget(org);
                      }}
                    >
                      <Text style={[styles.actText, { color: '#FFFFFF' }]}>Mark paid</Text>
                    </Pressable>
                    <Pressable
                      style={[styles.actBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}
                      onPress={() => {
                        setDeleteTarget(org);
                        setDeleteConfirmSlug('');
                      }}
                    >
                      <Text style={[styles.actText, { color: '#B91C1C' }]}>Delete</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </Card>

      {/* Separate Paper-Style Snapshot Document Modal */}
      {snapshot ? (
        <View style={styles.modalBackdrop}>
          <View style={styles.paperSheet}>
            <ScrollView contentContainerStyle={{ padding: isPhone ? 16 : 28 }}>
              <View style={styles.paperHeader}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1.5 }}>
                    ORGANIZATION SUMMARY SNAPSHOT
                  </Text>
                  <Text style={{ fontSize: isPhone ? 20 : 24, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
                    {snapshot.organization.display_name}
                  </Text>
                  <Text style={{ fontSize: 13, color: '#64748B', marginTop: 2 }}>
                    Portal: /{snapshot.organization.slug}/portal · Generated {formatDate(snapshot.generatedAt)}
                  </Text>
                </View>
                <Badge
                  label={formatStatusLabel(snapshot.organization.status)}
                  color={snapshot.organization.status === 'ACTIVE' ? '#16A34A' : '#DC2626'}
                />
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>1. Organization Details</Text>
                <Text style={styles.paperLine}>Legal Name: {snapshot.organization.legal_name}</Text>
                <Text style={styles.paperLine}>Contact Email: {snapshot.organization.primary_contact_email}</Text>
                <Text style={styles.paperLine}>Contact Phone: {snapshot.organization.primary_contact_phone || '—'}</Text>
                <Text style={styles.paperLine}>Workspace Slug: {snapshot.organization.slug}</Text>
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>2. Subscription & Billing</Text>
                <Text style={styles.paperLine}>
                  Plan: {snapshot.subscription?.plan_name ?? 'None'} ({snapshot.subscription?.plan_code ?? '—'})
                </Text>
                <Text style={styles.paperLine}>
                  Billing Cycle:{' '}
                  {formatBillingCycle(
                    snapshot.subscription?.billing_cycle,
                    snapshot.subscription?.starts_at,
                    snapshot.subscription?.expires_at
                  )}{' '}
                  · Price: ₹
                  {snapshot.subscription ? formatNumber(Math.round(Number(snapshot.subscription.price_paise) / 100)) : '0'}
                </Text>
                <Text style={styles.paperLine}>
                  Subscription Status: {formatStatusLabel(snapshot.subscription?.status)} · Renewal / Expiry:{' '}
                  {formatDate(snapshot.subscription?.expires_at)}
                </Text>
                <Text style={styles.paperLine}>
                  Plan Limits: Students {snapshot.subscription?.limits_snapshot?.max_students != null ? formatNumber(snapshot.subscription.limits_snapshot.max_students) : '—'} · Staff{' '}
                  {snapshot.subscription?.limits_snapshot?.max_staff != null ? formatNumber(snapshot.subscription.limits_snapshot.max_staff) : '—'} · Devices{' '}
                  {snapshot.subscription?.limits_snapshot?.max_devices != null ? formatNumber(snapshot.subscription.limits_snapshot.max_devices) : '—'} · Units{' '}
                  {snapshot.subscription?.limits_snapshot?.max_institutions != null ? formatNumber(snapshot.subscription.limits_snapshot.max_institutions) : '—'}
                </Text>
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>3. Connected Institutions / Units ({snapshot.institutions.length})</Text>
                {snapshot.institutions.map((inst: any) => (
                  <Text key={inst.id} style={styles.paperLine}>
                    • {inst.name} ({inst.unit_type.replace('_', ' ')}) — Code: {inst.code}
                  </Text>
                ))}
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>4. Admin Accounts ({snapshot.admins.length})</Text>
                {snapshot.admins.map((adm: any) => (
                  <Text key={adm.id} style={styles.paperLine}>
                    • {adm.full_name} — {adm.email ?? adm.username}
                    {adm.must_change_password ? ' (Pending first-login password change)' : ''}
                  </Text>
                ))}
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>5. Enabled Modules & Features</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {Object.entries(snapshot.entitlements ?? {}).map(([k, v]: [string, any]) => (
                    <Badge
                      key={k}
                      label={`${v.enabled ? '✓' : '✕'} ${v.name}`}
                      color={v.enabled ? '#166534' : '#475569'}
                    />
                  ))}
                </View>
              </View>

              <View style={styles.paperSection}>
                <Text style={styles.paperSecTitle}>6. Recent Invoices ({snapshot.recentInvoices.length})</Text>
                {snapshot.recentInvoices.length === 0 ? (
                  <Text style={styles.paperLine}>No invoices issued yet.</Text>
                ) : (
                  snapshot.recentInvoices.map((inv: any) => (
                    <Text key={inv.id} style={styles.paperLine}>
                      • {inv.invoice_number} — ₹{formatNumber(Math.round(Number(inv.amount_paise) / 100))} · {formatStatusLabel(inv.status)} · Due {formatDate(inv.due_date)}
                    </Text>
                  ))
                )}
              </View>
            </ScrollView>

            <View style={styles.paperFooter}>
              <Button
                label="Copy Summary"
                variant="outline"
                onPress={() => {
                  const text = `${snapshot.organization.display_name} (${snapshot.organization.slug})\nStatus: ${snapshot.organization.status}\nPlan: ${snapshot.subscription?.plan_name ?? 'None'}\nUnits: ${snapshot.institutions.length}\nAdmin: ${snapshot.admins.map((a: any) => a.email ?? a.username).join(', ')}`;
                  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(text);
                  }
                  setToast('Snapshot summary copied to clipboard');
                }}
              />
              {Platform.OS === 'web' && typeof window !== 'undefined' ? (
                <Button label="Print / Save PDF" variant="accent" onPress={() => printSnapshotDocument(snapshot)} />
              ) : null}
              <Button label="Close" variant="primary" onPress={() => setSnapshot(null)} />
            </View>
          </View>
        </View>
      ) : null}

      {/* Boxed Usage Breakdown Modal (Given / Used / Remaining) */}
      {usageModal ? (
        <View style={styles.modalBackdrop}>
          <View style={[styles.paperSheet, { maxWidth: 820 }]}>
            <ScrollView contentContainerStyle={{ padding: 24 }}>
              <View style={styles.paperHeader}>
                <View>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1.2 }}>
                    PLAN USAGE BREAKDOWN
                  </Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: '#0F2747', marginTop: 2 }}>
                    {usageModal.org.display_name}
                  </Text>
                  <Text style={{ fontSize: 13, color: '#64748B' }}>
                    Plan: {usageModal.usage.plan_name} ({usageModal.usage.plan_code})
                    {usageModal.usage.expires_at
                      ? ` · Renews ${formatDate(usageModal.usage.expires_at)}`
                      : ''}
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 16 }}>
                {(usageModal.usage.metrics ?? []).map((m: any) => {
                  const pct = m.limit ? Math.min(100, Math.round((m.used / m.limit) * 100)) : 0;
                  return (
                    <View key={m.key} style={styles.usageBox}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>{m.label}</Text>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
                        <View>
                          <Text style={styles.uMini}>Given (Limit)</Text>
                          <Text style={styles.uVal}>{m.limit != null ? formatNumber(m.limit) : '∞'}</Text>
                        </View>
                        <View>
                          <Text style={styles.uMini}>Used</Text>
                          <Text style={[styles.uVal, { color: '#0D9488' }]}>{formatNumber(m.used)}</Text>
                        </View>
                        <View>
                          <Text style={styles.uMini}>Remaining</Text>
                          <Text style={[styles.uVal, { color: m.remaining === 0 ? '#DC2626' : '#166534' }]}>
                            {m.remaining != null ? formatNumber(m.remaining) : '∞'}
                          </Text>
                        </View>
                      </View>
                      <View style={{ height: 8, backgroundColor: '#E2E8F0', borderRadius: 999, marginTop: 10, overflow: 'hidden' }}>
                        <View style={{ height: '100%', width: `${pct}%`, backgroundColor: pct > 85 ? '#DC2626' : '#0D9488' }} />
                      </View>
                      <Text style={{ fontSize: 11, color: '#64748B', marginTop: 4 }}>{pct}% used</Text>
                    </View>
                  );
                })}
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 }}>
                <View style={[styles.usageBox, { minWidth: isPhone ? 130 : 160 }]}>
                  <Text style={styles.uMini}>Notifications Sent</Text>
                  <Text style={styles.uVal}>{formatNumber(usageModal.usage.notifications_sent)}</Text>
                </View>
                <View style={[styles.usageBox, { minWidth: isPhone ? 130 : 160 }]}>
                  <Text style={styles.uMini}>Storage Used</Text>
                  <Text style={styles.uVal}>{(usageModal.usage.storage_bytes / 1024).toFixed(1)} KB</Text>
                </View>
                <View style={[styles.usageBox, { minWidth: isPhone ? 130 : 160 }]}>
                  <Text style={styles.uMini}>Attendance Scans</Text>
                  <Text style={styles.uVal}>{formatNumber(usageModal.usage.scans_count)}</Text>
                </View>
              </View>
            </ScrollView>
            <View style={styles.paperFooter}>
              <Button label="Close" variant="primary" onPress={() => setUsageModal(null)} />
            </View>
          </View>
        </View>
      ) : null}

      <Modal visible={Boolean(holdTarget)} transparent animationType="fade" onRequestClose={() => setHoldTarget(null)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ width: '100%', maxWidth: 480, borderColor: '#DC2626', borderWidth: 2 }}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#991B1B', marginBottom: 4 }}>
              Put "{holdTarget?.display_name}" on HOLD
            </Text>
            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 10 }}>
              Portal access &amp; logins are paused immediately until you click Resume or record payment.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {['Overdue payment', 'Trial expired', 'Over usage limit', 'Pending KYC verification'].map((preset) => (
                <Pressable
                  key={preset}
                  onPress={() => setHoldReason(preset)}
                  style={[styles.filterPill, holdReason === preset && { backgroundColor: '#FEE2E2', borderColor: '#DC2626' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#991B1B' }}>{preset}</Text>
                </Pressable>
              ))}
            </View>
            <FormField label="Reason for Hold" required value={holdReason} onChangeText={setHoldReason} placeholder="e.g. Overdue payment" />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              <Button label="Confirm Hold" variant="danger" onPress={confirmHold} />
              <Button label="Cancel" variant="outline" onPress={() => setHoldTarget(null)} />
            </View>
          </Card>
        </View>
      </Modal>

      <Modal visible={Boolean(chargeTarget)} transparent animationType="fade" onRequestClose={() => setChargeTarget(null)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ width: '100%', maxWidth: 500, borderColor: '#0F2747', borderWidth: 2 }}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
              Charge &amp; Create Payment Link — {chargeTarget?.display_name}
            </Text>
            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 10 }}>
              Creates a net receivable invoice &amp; shareable checkout link supporting Razorpay, Stripe, 0% UPI &amp; Bank Transfer.
            </Text>
            <View style={styles.grid}>
              <NumberField label="Net Bill Amount (INR)" required value={chargeAmount} onChange={setChargeAmount} />
              <CalendarDatePickerField label="Due Date" required value={chargeDue} onChange={setChargeDue} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              <Button label="Issue Invoice & Generate Link" variant="primary" onPress={submitCharge} />
              <Button label="Cancel" variant="outline" onPress={() => setChargeTarget(null)} />
            </View>
          </Card>
        </View>
      </Modal>

      <Modal visible={Boolean(paidTarget)} transparent animationType="fade" onRequestClose={() => setPaidTarget(null)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ width: '100%', maxWidth: 520, borderColor: '#16A34A', borderWidth: 2 }}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#166534', marginBottom: 8 }}>
              Mark Paid (Manual Payment) — {paidTarget?.display_name}
            </Text>
            <View style={styles.grid}>
              <NumberField label="Amount (INR)" required value={paidAmount} onChange={setPaidAmount} />
              <FormField label="Reference Number" required value={paidRef} onChangeText={setPaidRef} placeholder="UTR / Cheque / Receipt #" />
              <CalendarDatePickerField label="Paid On" required value={paidDate} onChange={setPaidDate} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              <Button label="Record Payment & Activate" variant="accent" onPress={submitMarkPaid} />
              <Button label="Cancel" variant="outline" onPress={() => setPaidTarget(null)} />
            </View>
          </Card>
        </View>
      </Modal>

      <Modal visible={Boolean(payLinkModal)} transparent animationType="fade" onRequestClose={() => setPayLinkModal(null)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ width: '100%', maxWidth: 520, borderColor: '#0D9488', borderWidth: 2 }}>
            <Text style={{ fontSize: 11, fontWeight: '900', color: '#0D9488', letterSpacing: 1 }}>SHAREABLE CLIENT PAYMENT LINK</Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
              {payLinkModal?.orgName} — {payLinkModal?.invoiceNumber}
            </Text>
            <Text style={{ fontSize: 13, color: '#334155', marginTop: 4, marginBottom: 10 }}>
              Net Bill: ₹{formatNumber(payLinkModal?.amountInr ?? 0)} ({payLinkModal?.status}) · Client sees 0% Fee UPI/Bank options &amp; auto grossed-up card checkout.
            </Text>
            <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', marginBottom: 12 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }} selectable>
                {Platform.OS === 'web' && typeof window !== 'undefined'
                  ? `${window.location.origin}${payLinkModal?.paymentUrl ?? ''}`
                  : payLinkModal?.paymentUrl}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                label="Copy Payment Link"
                variant="accent"
                onPress={() => {
                  const full =
                    Platform.OS === 'web' && typeof window !== 'undefined'
                      ? `${window.location.origin}${payLinkModal?.paymentUrl ?? ''}`
                      : payLinkModal?.paymentUrl ?? '';
                  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(full);
                  }
                  setToast('Client Payment Link copied!');
                }}
              />
              <Button
                label="Open Checkout Page"
                variant="primary"
                onPress={() => {
                  if (payLinkModal?.paymentUrl) {
                    if (Platform.OS === 'web' && typeof window !== 'undefined') {
                      window.open(payLinkModal.paymentUrl, '_blank');
                    } else {
                      router.push(payLinkModal.paymentUrl as any);
                    }
                  }
                }}
              />
              <Button label="Close" variant="outline" onPress={() => setPayLinkModal(null)} />
            </View>
          </Card>
        </View>
      </Modal>

      <Modal visible={Boolean(deleteTarget)} transparent animationType="fade" onRequestClose={() => setDeleteTarget(null)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ width: '100%', maxWidth: 480, borderColor: '#DC2626', borderWidth: 2 }}>
            <Text style={{ fontSize: 11, fontWeight: '900', color: '#DC2626', letterSpacing: 1 }}>PERMANENT TENANT REMOVAL</Text>
            <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
              Delete {deleteTarget?.display_name}?
            </Text>
            <Text style={{ fontSize: 13, color: '#334155', marginTop: 6, marginBottom: 10, lineHeight: 19 }}>
              This permanently removes this demo/test organization and ALL its institutions, staff logins, students, attendance logs, wallets, invoices, and alerts. Export a Takeout Archive first if you need a backup.
            </Text>
            <FormField
              label={`Type "${deleteTarget?.slug ?? ''}" to confirm`}
              required
              autoCapitalize="none"
              value={deleteConfirmSlug}
              onChangeText={setDeleteConfirmSlug}
              placeholder={deleteTarget?.slug ?? ''}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
              <Button
                label={deletingOrg ? 'Deleting...' : 'Permanently Delete Org'}
                variant="danger"
                loading={deletingOrg}
                onPress={() => void confirmDeleteOrg()}
              />
              <Button label="Cancel" variant="outline" onPress={() => setDeleteTarget(null)} />
            </View>
          </Card>
        </View>
      </Modal>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  headerRightWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, maxWidth: '100%', flexShrink: 1 },
  headerActionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, maxWidth: '100%' },
  topSearchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 220,
    maxWidth: 360,
    height: 46,
    borderWidth: 1.5,
    borderColor: '#0F2747',
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10
  },
  topSearchInput: { flex: 1, minWidth: 0, height: 42, fontSize: 14, color: '#0F172A' },
  bellBtn: { paddingHorizontal: 14, minHeight: 46, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', justifyContent: 'center' },
  kpiRow: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  kpiCard: { flex: 1, minWidth: 190 },
  kpiLabel: { fontSize: 12, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  kpiValue: { fontSize: 28, fontWeight: '900', color: '#0F2747', marginTop: 6 },
  kpiSub: { fontSize: 11.5, color: '#64748B', marginTop: 4, lineHeight: 16 },
  selectAllBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginBottom: 10,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  checkboxBox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: '#64748B',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center'
  },
  checkboxBoxChecked: {
    backgroundColor: '#0F2747',
    borderColor: '#0F2747'
  },
  checkboxMark: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    lineHeight: 16
  },
  bulkHoldPanel: {
    padding: 14,
    marginBottom: 12,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#DC2626',
    backgroundColor: '#FEF2F2'
  },
  nonOverdueWarn: {
    padding: 10,
    marginBottom: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FB923C',
    backgroundColor: '#FFF7ED'
  },
  tableHeaderRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 },
  filterBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 14 },
  filterPillsWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, flex: 1, minWidth: 200 },
  searchInput: { minWidth: 200, flex: 1, height: 42, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, backgroundColor: '#FFFFFF', color: '#0F172A' },
  filterPill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  orgRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12, paddingVertical: 14, borderTopWidth: 1, borderColor: '#E2E8F0', maxWidth: '100%' },
  colOrg: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 180, flex: 1.3 },
  orgAvatar: { width: 40, height: 40, borderRadius: 8, backgroundColor: '#0F2747', alignItems: 'center', justifyContent: 'center' },
  colMeta: { minWidth: 140, flex: 0.9 },
  colSub: { minWidth: 155, flex: 1 },
  colFeats: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, minWidth: 140, flex: 1 },
  featPill: { backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  colActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%', paddingTop: 6, justifyContent: 'flex-start' },
  actBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  actText: { fontSize: 12, fontWeight: '700', color: '#0F2747' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  modalBackdrop: {
    position: Platform.OS === 'web' ? ('fixed' as any) : 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    zIndex: 9998
  },
  paperSheet: {
    width: '100%',
    maxWidth: 780,
    maxHeight: '90%' as any,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    overflow: 'hidden'
  },
  paperHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingBottom: 14,
    borderBottomWidth: 2,
    borderColor: '#0F2747',
    marginBottom: 14
  },
  paperSection: { marginBottom: 16, paddingBottom: 12, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  paperSecTitle: { fontSize: 14, fontWeight: '800', color: '#0F2747', marginBottom: 6, textTransform: 'uppercase' },
  paperLine: { fontSize: 13, color: '#1E293B', lineHeight: 20 },
  paperFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 10,
    paddingHorizontal: 24,
    paddingVertical: 14,
    backgroundColor: '#F8FAFC',
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  usageBox: {
    flex: 1,
    minWidth: 220,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 14,
    backgroundColor: '#F8FAFC'
  },
  uMini: { fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  uVal: { fontSize: 20, fontWeight: '900', color: '#0F2747', marginTop: 2 }
});
