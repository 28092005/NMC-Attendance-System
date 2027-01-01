import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

export default function BroadcastNotificationsInboxScreen() {
  const router = useRouter();
  const { activeInstitution, lastWsEvent, tenant } = useAuth();
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';
  const [items, setItems] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState<'ALL' | 'UNREAD' | 'PARENTS' | 'STAFF'>('ALL');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const qs = activeInstitution ? `?institutionId=${encodeURIComponent(activeInstitution.id)}` : '';
      const res = await apiRequest<{ items: any[]; unreadCount: number }>(`/api/v1/inbox${qs}`);
      setItems(res.items ?? []);
      setUnreadCount(Number(res.unreadCount ?? 0));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (lastWsEvent?.type === 'alert.created') {
      void load();
    }
  }, [lastWsEvent?.timestamp]);

  const markRead = async (noticeId: string) => {
    try {
      await apiRequest(`/api/v1/inbox/${noticeId}/read`, { method: 'POST', body: '{}' });
      setItems((cur) => cur.map((n) => (n.id === noticeId ? { ...n, is_read: true } : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const markAllRead = async () => {
    try {
      await apiRequest('/api/v1/inbox/mark-all-read', { method: 'POST', body: '{}' });
      setItems((cur) => cur.map((n) => ({ ...n, is_read: true })));
      setUnreadCount(0);
      setToast('All notifications marked read');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const filtered = items.filter((n) => {
    if (filter === 'UNREAD') return !n.is_read;
    if (filter === 'PARENTS') return n.audience === 'PARENTS' || n.audience === 'ALL';
    if (filter === 'STAFF') return n.audience === 'STAFF' || n.audience === 'ALL';
    return true;
  });

  return (
    <AppShell
      title="Notifications & Broadcasts"
      subtitle={`Universal inbox for all roles · ${unreadCount} unread`}
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label="Mark All Read" variant="outline" onPress={markAllRead} />
          <Button label="Refresh" variant="primary" onPress={load} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      <Card>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {(['ALL', 'UNREAD', 'PARENTS', 'STAFF'] as const).map((f) => {
            const active = filter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setFilter(f)}
                style={[styles.chip, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                  {f === 'UNREAD' ? `Unread (${unreadCount})` : formatStatusLabel(f)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {loading ? (
          <LoadingView label="Loading broadcasts..." />
        ) : filtered.length === 0 ? (
          <Text style={{ color: '#64748B', fontSize: 13 }}>No broadcast notifications in this view.</Text>
        ) : (
          filtered.map((n) => {
            const pinMatch = String(n.body || '').match(/pinResetToken=([A-Za-z0-9_-]+)/);
            return (
            <View
              key={n.id}
              style={[
                styles.row,
                !n.is_read && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }
              ]}
            >
              <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {!n.is_read ? <Badge label="NEW" color="#0D9488" /> : null}
                  <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 14 }}>{n.title}</Text>
                </View>
                <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>{n.body}</Text>
                <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                  {formatStatusLabel(n.audience)} · {n.created_by_name || 'Campus Admin'} · {formatDate(n.created_at)}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                {pinMatch?.[1] ? (
                  <Button
                    label="Open Reset PIN Link →"
                    variant="accent"
                    onPress={() => {
                      if (!n.is_read) void markRead(n.id);
                      router.push(`${base}/parent?pinResetToken=${encodeURIComponent(pinMatch[1])}&via=PORTAL` as any);
                    }}
                  />
                ) : null}
                {!n.is_read ? (
                  <Button label="Mark Read" variant="outline" onPress={() => markRead(n.id)} />
                ) : (
                  <Badge label="Read" color="#64748B" />
                )}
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

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 8,
    backgroundColor: '#FFFFFF'
  }
});
