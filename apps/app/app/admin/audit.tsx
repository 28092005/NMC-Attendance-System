import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, EmptyState, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatNumber } from '@/utils/format';

const ENTITY_FILTERS = [
  { key: 'ALL', label: 'All Records' },
  { key: 'users', label: 'Users & Logins' },
  { key: 'people', label: 'Students & Staff' },
  { key: 'staff_leave_requests', label: 'Leaves' },
  { key: 'substitution_matrix_assignments', label: 'Substitution Matrix' },
  { key: 'institution_settings', label: 'Settings & Rules' },
  { key: 'institutions', label: 'Units' }
] as const;

export default function TenantAuditScreen() {
  const { theme } = useTheme();
  const { accessToken } = useAuth();
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [searchQ, setSearchQ] = useState('');
  const [entityType, setEntityType] = useState<string>('ALL');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const buildQuery = useCallback(() => {
    const qs = new URLSearchParams({ limit: '250' });
    if (entityType !== 'ALL') qs.set('entityType', entityType);
    if (searchQ.trim()) qs.set('search', searchQ.trim());
    if (from.trim()) qs.set('from', from.trim());
    if (to.trim()) qs.set('to', to.trim());
    return qs;
  }, [entityType, searchQ, from, to]);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await apiRequest<{ items: any[] }>(`/api/v1/audit-logs?${buildQuery().toString()}`);
      setLogs(res.items ?? []);
    } catch (e: any) {
      setErr(e?.message || 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const searchAutocomplete = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const res = await apiRequest<{ items: any[] }>(
        `/api/v1/audit-logs?limit=25&search=${encodeURIComponent(query)}`
      );
      const seen = new Set<string>();
      const out: TypeaheadItem[] = [];
      for (const l of res.items ?? []) {
        const actor = l.actor_label || l.actor_type || 'Admin';
        const nv = l.new_value && typeof l.new_value === 'object' ? l.new_value : {};
        const reason = nv.reason || nv.deactivation_reason || '';
        const key = `${l.action}-${actor}-${l.entity_id || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: l.id,
          title: `${l.action} · ${actor}`,
          subtitle: `${l.entity_type || '-'}${l.entity_id ? ` · ${l.entity_id}` : ''}${reason ? ` · Reason: ${reason}` : ''}`,
          badge: new Date(l.created_at).toLocaleDateString(),
          raw: l
        });
      }
      return out;
    },
    []
  );

  const exportCsv = async () => {
    setExporting(true);
    setErr(null);
    try {
      const url = `${API_BASE_URL}/api/v1/audit-logs/export?${buildQuery().toString()}`;
      const res = await fetch(url, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || `Export failed (${res.status})`);
      }
      const csv = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
      }
      setToast(`Exported ${formatNumber(logs.length)} filtered audit record(s) to CSV.`);
    } catch (e: any) {
      setErr(e?.message || 'Could not export audit logs.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <AppShell
      title="Audit Logs & Compliance Export"
      subtitle="Append-only trail of edits, deactivations, substitutions, roles & security checks"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label="Export CSV" variant="accent" loading={exporting} onPress={() => void exportCsv()} />
          <Button label="Refresh" variant="outline" onPress={() => void loadLogs()} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}

      <Card style={{ overflow: 'visible' as any }}>
        <View style={{ gap: 10, marginBottom: 12 }}>
          <View style={{ position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
            <TypeaheadSearch
              label="Search Audit Trail (Autocomplete)"
              value={searchQ}
              onChangeText={setSearchQ}
              onFetch={searchAutocomplete}
              onSelect={(item) => setSearchQ(item.raw?.actor_label || item.raw?.action || item.title)}
              onSubmitQuery={(q) => setSearchQ(q)}
              placeholder="Search by actor, action, target ID, or deactivation reason..."
            />
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
            <View style={{ flex: 1, minWidth: 165 }}>
              <CalendarDatePickerField label="From Date (Optional)" value={from} onChange={setFrom} />
            </View>
            <View style={{ flex: 1, minWidth: 165 }}>
              <CalendarDatePickerField label="To Date (Optional)" value={to} onChange={setTo} />
            </View>
            {(from || to || searchQ || entityType !== 'ALL') ? (
              <View style={{ marginBottom: 10 }}>
                <Button
                  label="Clear Filters"
                  variant="outline"
                  onPress={() => {
                    setFrom('');
                    setTo('');
                    setSearchQ('');
                    setEntityType('ALL');
                  }}
                />
              </View>
            ) : null}
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {ENTITY_FILTERS.map((ef) => {
              const active = entityType === ef.key;
              return (
                <Pressable
                  key={ef.key}
                  onPress={() => setEntityType(ef.key)}
                  style={{
                    paddingHorizontal: 11,
                    paddingVertical: 6,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: active ? theme.primary : '#CBD5E1',
                    backgroundColor: active ? theme.primary : '#FFFFFF'
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                    {ef.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {loading ? (
          <LoadingView label="Loading audit records..." />
        ) : logs.length === 0 ? (
          <EmptyState title="No matching audit records" subtitle="Adjust filters or search criteria above." />
        ) : (
          logs.map((l) => {
            const nv = l.new_value && typeof l.new_value === 'object' ? l.new_value : {};
            const reason = nv.reason || nv.deactivation_reason || nv.notes || '';
            const isAlertAction =
              String(l.action || '').includes('DEACTIVATED') || String(l.action || '').includes('FAILED');
            return (
              <View key={l.id} style={{ paddingVertical: 10, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Badge label={l.action} color={isAlertAction ? '#DC2626' : theme.primary} />
                  <Text style={{ fontWeight: '700', color: theme.text }}>{l.actor_label ?? l.actor_type}</Text>
                  <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                    {new Date(l.created_at).toLocaleString()}
                  </Text>
                </View>
                {reason ? (
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: isAlertAction ? '#991B1B' : '#0F766E' }}>
                    Reason: {reason}
                  </Text>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                    Entity: {l.entity_type} · Target ID: {l.entity_id ?? '-'}
                  </Text>
                  <Badge label={`IP: ${l.ip_address || 'Local'}`} color="#475569" />
                  <Badge label={`Device: ${l.device_summary || 'Web / App'}`} color="#0D9488" />
                </View>
              </View>
            );
          })
        )}
      </Card>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
