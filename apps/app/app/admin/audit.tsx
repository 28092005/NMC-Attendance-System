import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Card, LoadingView } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

export default function TenantAuditScreen() {
  const { theme } = useTheme();
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<any>('/api/v1/audit-logs?limit=100')
      .then((res) => setLogs(res.items ?? []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <AppShell title="Tenant Audit Logs" subtitle="Immutable append-only record of settings, roles, resets & device/IP trails">
      {loading ? (
        <LoadingView />
      ) : (
        <Card>
          {logs.map((l) => (
            <View key={l.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0', gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Badge label={l.action} color={theme.primary} />
                <Text style={{ fontWeight: '600', color: theme.text }}>{l.actor_label ?? l.actor_type}</Text>
                <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                  {new Date(l.created_at).toLocaleString()}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Badge label={`🌐 IP: ${l.ip_address || 'Local'}`} color="#475569" />
                <Badge label={`💻 Device: ${l.device_summary || 'Web / App'}`} color="#4F46E5" />
              </View>
              <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                Entity: {l.entity_type} · ID: {l.entity_id ?? '-'}
              </Text>
            </View>
          ))}
        </Card>
      )}
    </AppShell>
  );
}
