import React, { useCallback, useEffect, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Button, Card, LoadingView } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

export default function SuperAuditScreen() {
  const { theme } = useTheme();
  const [logs, setLogs] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (q = search) => {
    setLoading(true);
    try {
      const qs = q.trim() ? `&action=${encodeURIComponent(q.trim())}` : '';
      const res = await apiRequest<any>(`/api/v1/super/audit-logs?limit=200${qs}`);
      setLogs(res.items ?? []);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load(search);
    }, 200);
    return () => clearTimeout(t);
  }, [search]);

  return (
    <AppShell
      title="Global Audit Logs"
      subtitle="Strictly append-only platform & tenant activity trail with real client IP & device fingerprint"
      headerRight={<Button label="Refresh" variant="outline" onPress={() => void load()} />}
    >
      <Card style={{ marginBottom: 12 }}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Filter by action, actor, IP address (e.g. 192.168), or device (Chrome, Android)..."
          placeholderTextColor="#94A3B8"
          style={{
            borderWidth: 1,
            borderColor: '#CBD5E1',
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 14,
            backgroundColor: '#FFFFFF',
            color: '#0F172A'
          }}
        />
      </Card>
      {loading ? (
        <LoadingView />
      ) : (
        <Card>
          {logs.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No matching audit events found.</Text>
          ) : (
            logs.map((l) => {
              const devLabel = l.device_summary || (l.user_agent ? String(l.user_agent).slice(0, 60) : null);
              return (
                <View key={l.id} style={{ paddingVertical: 11, borderBottomWidth: 1, borderColor: '#E2E8F0', gap: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Badge label={l.action} color={theme.primary} />
                    <Text style={{ fontWeight: '700', color: theme.text }}>{l.actor_label ?? l.actor_type}</Text>
                    {l.tenant_name ? <Badge label={l.tenant_name} color="#0D9488" /> : null}
                    <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                      {new Date(l.created_at).toLocaleString()}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 }}>
                    <Badge label={`🌐 IP: ${l.ip_address || 'Local / Unknown'}`} color="#475569" />
                    <Badge label={`💻 Device: ${devLabel || 'Server / API'}`} color="#4F46E5" />
                    {l.device_id ? <Badge label={`ID: ${String(l.device_id).slice(0, 12)}`} color="#0F766E" /> : null}
                  </View>
                  <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                    Entity: {l.entity_type} · ID: {l.entity_id ?? '-'}
                  </Text>
                  {l.user_agent ? (
                    <Text style={{ color: '#94A3B8', fontSize: 11 }} numberOfLines={1}>
                      UA: {l.user_agent}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </Card>
      )}
    </AppShell>
  );
}
