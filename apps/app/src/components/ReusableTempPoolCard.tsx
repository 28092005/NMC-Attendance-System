import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { Badge, Button, Card, FormField, NumberField } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { plural } from '@/utils/format';

interface ReusableTempPoolCardProps {
  institutionId: string;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  onError: (msg: string) => void;
}

export function ReusableTempPoolCard({ institutionId, onToast, onError }: ReusableTempPoolCardProps) {
  const { accessToken } = useAuth();
  const [items, setItems] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [count, setCount] = useState<number | null>(10);
  const [prefix, setPrefix] = useState('TMP');
  const [generating, setGenerating] = useState(false);
  const [showAudit, setShowAudit] = useState(false);

  const loadPool = useCallback(async () => {
    if (!institutionId) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ items: any[]; audit: any[] }>(
        `/api/v1/temp-pool?institutionId=${encodeURIComponent(institutionId)}`
      );
      setItems(res.items ?? []);
      setAudit(res.audit ?? []);
    } catch (e: any) {
      onError(e.message || 'Failed to load reusable temp ID pool');
    } finally {
      setLoading(false);
    }
  }, [institutionId, onError]);

  useEffect(() => {
    void loadPool();
  }, [loadPool]);

  const handleGenerate = async (presetCount?: number) => {
    const qty = presetCount ?? count ?? 10;
    if (qty < 1 || qty > 200) {
      onError('Enter a card count between 1 and 200.');
      return;
    }
    setGenerating(true);
    try {
      const res = await apiRequest<{ created_count: number }>('/api/v1/temp-pool/generate', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: institutionId,
          count: Math.round(qty),
          prefix: prefix.trim().toUpperCase() || 'TMP'
        })
      });
      onToast(`Generated ${plural(res.created_count, 'reusable temp ID card')}!`);
      await loadPool();
    } catch (e: any) {
      onError(e.message || 'Failed to generate pool');
    } finally {
      setGenerating(false);
    }
  };

  const handlePrintPool = async () => {
    try {
      const url = `${API_BASE_URL}/api/v1/temp-pool/print?institutionId=${encodeURIComponent(institutionId)}`;
      const res = await fetch(url, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) throw new Error(`Print sheet failed (${res.status})`);
      const html = await res.text();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const w = window.open('', '_blank');
        if (w) {
          w.document.open();
          w.document.write(html);
          w.document.close();
        }
      }
      onToast('Opened printable A4 Temp ID Pool sheet!');
    } catch (e: any) {
      onError(e.message || 'Failed to print pool sheet');
    }
  };

  const handleReturn = async (id: string, poolCode: string) => {
    try {
      await apiRequest(`/api/v1/temp-pool/${id}/return`, { method: 'POST', body: '{}' });
      onToast(`${poolCode} returned & ready for reuse!`);
      await loadPool();
    } catch (e: any) {
      onError(e.message);
    }
  };

  const handleToggle = async (id: string, poolCode: string, disable: boolean) => {
    try {
      await apiRequest(`/api/v1/temp-pool/${id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ disable })
      });
      onToast(`${poolCode} ${disable ? 'disabled' : 're-enabled'}.`);
      await loadPool();
    } catch (e: any) {
      onError(e.message);
    }
  };

  const avail = items.filter((i) => i.status === 'AVAILABLE').length;
  const assigned = items.filter((i) => i.status === 'ASSIGNED').length;
  const expired = items.filter((i) => i.status === 'EXPIRED').length;

  return (
    <Card style={{ borderColor: '#0284C7', borderWidth: 1.5 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747' }}>
            Reusable Temporary ID Card Pool ({items.length})
          </Text>
          <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
            Pre-print durable cards (TMP-001, TMP-002...). Guards scan any available card at the gate to allocate it &amp; mark the student Present immediately.
          </Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Badge label={`${avail} Available`} color="#16A34A" />
          <Badge label={`${assigned} Assigned`} color="#0284C7" />
          {expired > 0 ? <Badge label={`${expired} Expired`} color="#DC2626" /> : null}
        </View>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', marginBottom: 12 }}>
        <View style={{ width: 120 }}>
          <FormField label="Prefix" value={prefix} onChangeText={(v) => setPrefix(v.toUpperCase())} placeholder="TMP" />
        </View>
        <View style={{ width: 120 }}>
          <NumberField label="Count" allowDecimal={false} value={count} onChange={setCount} />
        </View>
        <Button label={generating ? 'Generating...' : '+ Generate Pool'} variant="accent" loading={generating} onPress={() => void handleGenerate()} />
        <Pressable onPress={() => void handleGenerate(10)} style={{ paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' }}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>+10</Text>
        </Pressable>
        <Pressable onPress={() => void handleGenerate(15)} style={{ paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' }}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>+15</Text>
        </Pressable>
        <Pressable onPress={() => void handleGenerate(20)} style={{ paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' }}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>+20</Text>
        </Pressable>
        {items.length > 0 ? <Button label="Print A4 Pool Sheet" variant="primary" onPress={() => void handlePrintPool()} /> : null}
        <Button label={showAudit ? 'Hide Audit Log' : `Audit Log (${audit.length})`} variant="outline" onPress={() => setShowAudit((v) => !v)} />
      </View>

      {loading ? (
        <Text style={{ fontSize: 12.5, color: '#64748B' }}>Loading reusable card pool...</Text>
      ) : items.length === 0 ? (
        <Text style={{ fontSize: 12.5, color: '#64748B', fontStyle: 'italic' }}>
          No pooled cards generated yet. Tap "+10" or "+ Generate Pool" above to create your first printable batch.
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {items.map((it) => {
            const stColor =
              it.status === 'AVAILABLE' ? '#16A34A' : it.status === 'ASSIGNED' ? '#0284C7' : it.status === 'EXPIRED' ? '#DC2626' : '#64748B';
            return (
              <View
                key={it.id}
                style={{
                  minWidth: 195,
                  flex: 1,
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: it.status === 'AVAILABLE' ? '#86EFAC' : '#CBD5E1',
                  backgroundColor: it.status === 'AVAILABLE' ? '#F0FDF4' : '#FFFFFF',
                  gap: 4
                }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F2747' }}>{it.pool_code}</Text>
                  <Badge label={it.status} color={stColor} />
                </View>
                {it.assigned_name ? (
                  <View style={{ gap: 2 }}>
                    <Text style={{ fontSize: 11.5, color: '#334155', fontWeight: '700' }}>
                      {it.assigned_name} ({it.assigned_srn})
                    </Text>
                    {it.reason ? (
                      <Text style={{ fontSize: 11, color: '#0F766E', fontWeight: '700' }}>
                        Reason: {it.reason}
                      </Text>
                    ) : null}
                  </View>
                ) : (
                  <Text style={{ fontSize: 11.5, color: '#64748B' }}>Ready at gate</Text>
                )}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  {it.status === 'ASSIGNED' || it.status === 'EXPIRED' ? (
                    <Pressable onPress={() => void handleReturn(it.id, it.pool_code)} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: '#0F2747' }}>
                      <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '800' }}>Return to Pool</Text>
                    </Pressable>
                  ) : null}
                  <Pressable onPress={() => void handleToggle(it.id, it.pool_code, it.status !== 'DISABLED')} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1' }}>
                    <Text style={{ color: '#334155', fontSize: 11, fontWeight: '700' }}>{it.status === 'DISABLED' ? 'Enable' : 'Disable'}</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {showAudit && audit.length > 0 ? (
        <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>Recent Pool Audit Logs</Text>
          {audit.slice(0, 12).map((a) => (
            <Text key={a.id} style={{ fontSize: 11.5, color: '#475569', paddingVertical: 2 }}>
              • <Text style={{ fontWeight: '800' }}>{a.pool_code}</Text> — {a.action}
              {a.student_name ? ` (${a.student_name} / ${a.student_srn})` : ''}
              {a.reason ? ` · Reason: ${a.reason}` : ''} · by {a.actor_name} · {new Date(a.created_at).toLocaleString()}
            </Text>
          ))}
        </View>
      ) : null}
    </Card>
  );
}
