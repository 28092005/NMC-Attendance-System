import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Card, LoadingView } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

export default function SuperAuditScreen() {
  const { theme } = useTheme();
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<any>('/api/v1/super/audit-logs?limit=150')
      .then((res) => setLogs(res.items))
      .finally(() => setLoading(false));
  }, []);

  return (
    <AppShell title="Global Audit Logs" subtitle="Strictly append-only platform & tenant activity trail">
      {loading ? (
        <LoadingView />
      ) : (
        <Card>
          {logs.map((l) => (
            <View key={l.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Badge label={l.action} color={theme.primary} />
                <Text style={{ fontWeight: '600', color: theme.text }}>{l.actor_label ?? l.actor_type}</Text>
                <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                  {new Date(l.created_at).toLocaleString()}
                </Text>
              </View>
              <Text style={{ color: theme.mutedText, fontSize: 12, marginTop: 4 }}>
                Entity: {l.entity_type} · ID: {l.entity_id ?? '-'}
              </Text>
            </View>
          ))}
        </Card>
      )}
    </AppShell>
  );
}
