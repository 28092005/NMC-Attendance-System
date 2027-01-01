import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { PublicLayout } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { formatDate, formatNumber } from '@/utils/format';

interface PublicGatewayOption {
  provider: string;
  display_name: string;
  mode: string;
  routing_note: string;
  platform_fee_percent: number;
  gateway_fee_percent: number;
  gateway_fixed_paise: number;
  pass_fee_to_payer: boolean;
  netPaise: number;
  feePaise: number;
  grossPaise: number;
  totalFeePercent: number;
  isZeroFee: boolean;
}

const fmtInr = (paise: number) => `₹${formatNumber(Math.round(Number(paise || 0) / 100))}`;

export default function PublicPaymentLinkScreen() {
  const router = useRouter();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const cleanToken = typeof token === 'string' ? token.trim() : '';

  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [data, setData] = useState<{
    invoice: any;
    organization: { display_name: string; slug: string; status: string };
    gateways: PublicGatewayOption[];
  } | null>(null);

  const [selectedProvider, setSelectedProvider] = useState<string>('');
  const [pendingOrder, setPendingOrder] = useState<{ orderId: string; grossPaise: number; netPaise: number; feePaise: number } | null>(null);
  const [utrRef, setUtrRef] = useState('');
  const [processing, setProcessing] = useState(false);

  const loadPaymentLink = useCallback(async () => {
    if (!cleanToken) {
      setLoading(false);
      setErr('Missing payment link token. Ask the One Smart ID QR team for a valid /pay?token=... link.');
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/public/pay/${encodeURIComponent(cleanToken)}`, {
        skipAuth: true
      });
      setData(res);
      const gws: PublicGatewayOption[] = res.gateways ?? [];
      if (gws.length > 0 && !gws.some((g) => g.provider === selectedProvider)) {
        const zeroFirst = gws.find((g) => g.isZeroFee) ?? gws[0];
        setSelectedProvider(zeroFirst.provider);
      }
    } catch (e: any) {
      setErr(e.message || 'Unable to load payment link.');
    } finally {
      setLoading(false);
    }
  }, [cleanToken]);

  useEffect(() => {
    void loadPaymentLink();
  }, [loadPaymentLink]);

  const activeGw = data?.gateways.find((g) => g.provider === selectedProvider) ?? data?.gateways[0] ?? null;

  const initiateCheckout = async () => {
    if (!cleanToken || !activeGw) return;
    setProcessing(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/public/pay/${encodeURIComponent(cleanToken)}/initiate`, {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ provider: activeGw.provider })
      });
      setPendingOrder({
        orderId: res.order.providerOrderId,
        grossPaise: res.breakdown.grossPaise,
        netPaise: res.breakdown.netPaise,
        feePaise: res.breakdown.feePaise
      });
      setUtrRef(`PAY-${activeGw.provider.slice(0, 3)}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
      setToast(`Payment order ready (${res.order.providerOrderId}). Complete confirmation below.`);
    } catch (e: any) {
      setErr(e.message || 'Could not start checkout.');
    } finally {
      setProcessing(false);
    }
  };

  const confirmPayment = async () => {
    if (!cleanToken || !activeGw) return;
    const refClean = utrRef.trim();
    if (refClean.length < 3) {
      setErr('Enter a valid UTR / Transaction Reference Number (min 3 characters).');
      return;
    }
    setProcessing(true);
    setErr(null);
    try {
      await apiRequest<any>(`/api/v1/public/pay/${encodeURIComponent(cleanToken)}/confirm`, {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          provider: activeGw.provider,
          order_id: pendingOrder?.orderId,
          reference_number: refClean
        })
      });
      setPendingOrder(null);
      setToast('Payment confirmed & organization activated!');
      await loadPaymentLink();
    } catch (e: any) {
      setErr(e.message || 'Failed to confirm payment.');
    } finally {
      setProcessing(false);
    }
  };

  return (
    <PublicLayout>
      <ScrollView contentContainerStyle={styles.container}>
        {loading ? (
          <LoadingView label="Loading itemized invoice & fee-transparent payment options..." />
        ) : err && !data ? (
          <Banner message={err} tone="error" />
        ) : data ? (
          <View style={{ gap: 16 }}>
            {err ? <Banner message={err} tone="error" /> : null}

            {/* Header Invoice Banner */}
            <Card style={{ borderColor: data.invoice.status === 'PAID' ? '#16A34A' : '#0F2747', borderWidth: 2 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Text style={{ fontSize: 11, fontWeight: '900', color: '#0D9488', letterSpacing: 1.2 }}>
                    ONE SMART ID QR · SECURE INVOICE CHECKOUT
                  </Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
                    {data.organization.display_name}
                  </Text>
                  <Text style={{ fontSize: 13, color: '#475569', marginTop: 2 }}>
                    Invoice {data.invoice.invoice_number} · Due {formatDate(data.invoice.due_date)}
                  </Text>
                </View>
                <Badge
                  label={data.invoice.status === 'PAID' ? '✓ PAID & ACTIVE' : data.invoice.status}
                  color={data.invoice.status === 'PAID' ? '#16A34A' : '#D97706'}
                />
              </View>

              {data.invoice.notes ? (
                <View style={styles.notesBox}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747', marginBottom: 4 }}>
                    ITEMIZED PLAN &amp; ADD-ON SERVICES BREAKDOWN
                  </Text>
                  {String(data.invoice.notes)
                    .split('\n')
                    .filter(Boolean)
                    .map((line, i) => (
                      <Text key={i} style={{ fontSize: 13, color: '#334155', lineHeight: 20 }}>
                        • {line}
                      </Text>
                    ))}
                </View>
              ) : null}

              <View style={styles.netRow}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F2747' }}>
                  Platform Net Bill Receivable
                </Text>
                <Text style={{ fontSize: 22, fontWeight: '900', color: '#0F2747' }}>
                  {fmtInr(data.invoice.net_amount_paise)}
                </Text>
              </View>
            </Card>

            {data.invoice.status === 'PAID' ? (
              <Card style={{ backgroundColor: '#F0FDF4', borderColor: '#16A34A', borderWidth: 1.5 }}>
                <Text style={{ fontSize: 18, fontWeight: '900', color: '#166534', marginBottom: 6 }}>
                  ✓ Payment Received — Portal Activated
                </Text>
                <Text style={{ fontSize: 13, color: '#14532D', lineHeight: 20 }}>
                  Method: {data.invoice.paid_gateway || 'Online'} · Reference: {data.invoice.paid_reference || 'Recorded'}{'\n'}
                  Net Settled: {fmtInr(data.invoice.net_amount_paise)} · Convenience Fee: {fmtInr(data.invoice.fee_amount_paise)}
                </Text>
                <View style={{ marginTop: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <Button
                    label={`Open ${data.organization.display_name} Portal`}
                    variant="accent"
                    onPress={() => router.push(`/${data.organization.slug}/portal` as any)}
                  />
                  <Button
                    label="← Return to Plans & Billing"
                    variant="primary"
                    onPress={() => router.push(`/${data.organization.slug}/plans` as any)}
                  />
                  <Button label="Go to Organization Login" variant="outline" onPress={() => router.push('/login' as any)} />
                </View>
              </Card>
            ) : (
              <Card>
                <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
                  Choose Payment Method (Transparent Fee Breakdown)
                </Text>
                <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 12 }}>
                  Zero-fee methods cost ₹0 extra. Card/Razorpay/Stripe methods automatically add gateway processing charges to the checkout total so our platform receives the exact bill amount after gateway deductions.
                </Text>

                <View style={{ gap: 10, marginBottom: 16 }}>
                  {data.gateways.map((gw) => {
                    const active = selectedProvider === gw.provider;
                    return (
                      <Pressable
                        key={gw.provider}
                        onPress={() => {
                          setSelectedProvider(gw.provider);
                          setPendingOrder(null);
                        }}
                        style={[
                          styles.gwCard,
                          active && { borderColor: gw.isZeroFee ? '#16A34A' : '#0F2747', borderWidth: 2, backgroundColor: gw.isZeroFee ? '#F0FDF4' : '#F8FAFC' }
                        ]}
                      >
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <View style={{ flex: 1, minWidth: 200 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                              <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>{gw.display_name}</Text>
                              {gw.isZeroFee ? (
                                <Badge label="₹0 PLATFORM FEE · 0% EXTRA" color="#16A34A" />
                              ) : (
                                <Badge label={`+${gw.totalFeePercent}% Gateway Fee`} color="#D97706" />
                              )}
                              {gw.mode === 'TEST' ? <Badge label="TEST MODE" color="#64748B" /> : null}
                            </View>
                            <Text style={{ fontSize: 12, color: '#475569', marginTop: 3 }}>{gw.routing_note}</Text>
                          </View>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B' }}>You Pay Total</Text>
                            <Text style={{ fontSize: 19, fontWeight: '900', color: gw.isZeroFee ? '#166534' : '#0F2747' }}>
                              {fmtInr(gw.grossPaise)}
                            </Text>
                            {gw.feePaise > 0 ? (
                              <Text style={{ fontSize: 11, color: '#B45309', fontWeight: '700' }}>
                                (Bill {fmtInr(gw.netPaise)} + {fmtInr(gw.feePaise)} fee)
                              </Text>
                            ) : (
                              <Text style={{ fontSize: 11, color: '#166534', fontWeight: '700' }}>
                                Zero extra fee!
                              </Text>
                            )}
                          </View>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>

                {activeGw ? (
                  <View style={styles.summaryBox}>
                    <View style={styles.sumLine}>
                      <Text style={styles.sumLbl}>Bill Subtotal (Plan + Enabled Add-Ons)</Text>
                      <Text style={styles.sumVal}>{fmtInr(activeGw.netPaise)}</Text>
                    </View>
                    <View style={styles.sumLine}>
                      <Text style={styles.sumLbl}>
                        Convenience / Gateway Fee ({activeGw.isZeroFee ? '0% — Recommended' : `${activeGw.totalFeePercent}% passed through`})
                      </Text>
                      <Text style={[styles.sumVal, { color: activeGw.feePaise === 0 ? '#16A34A' : '#B45309' }]}>
                        {activeGw.feePaise === 0 ? '₹0 (FREE)' : `+ ${fmtInr(activeGw.feePaise)}`}
                      </Text>
                    </View>
                    <View style={[styles.sumLine, { borderTopWidth: 1, borderColor: '#CBD5E1', paddingTop: 8, marginTop: 4 }]}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>Total Amount to Pay</Text>
                      <Text style={{ fontSize: 20, fontWeight: '900', color: '#0D9488' }}>{fmtInr(activeGw.grossPaise)}</Text>
                    </View>
                    <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 4 }}>
                      ✓ Platform settles exact net bill {fmtInr(activeGw.netPaise)} (excluding gateway charges).
                    </Text>

                    {!pendingOrder ? (
                      <View style={{ marginTop: 12 }}>
                        <Button
                          label={`Proceed to Pay ${fmtInr(activeGw.grossPaise)} via ${activeGw.provider}`}
                          variant="accent"
                          size="lg"
                          loading={processing}
                          onPress={() => void initiateCheckout()}
                        />
                      </View>
                    ) : (
                      <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: '#CBD5E1', gap: 8 }}>
                        <Banner
                          tone="info"
                          message={`Checkout Order ${pendingOrder.orderId} ready for ${fmtInr(pendingOrder.grossPaise)}. Confirm with your ${activeGw.provider === 'UPI' || activeGw.provider === 'BANK_TRANSFER' ? 'UTR / Bank Reference' : 'Payment / Test Reference'} below to activate instantly.`}
                        />
                        <FormField
                          label={activeGw.provider === 'UPI' || activeGw.provider === 'BANK_TRANSFER' ? 'UTR / Transaction Reference Number' : 'Payment / Order Reference ID'}
                          required
                          value={utrRef}
                          onChangeText={setUtrRef}
                          placeholder="e.g. UTR3290198234"
                        />
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          <Button
                            label={`Confirm Paid (${fmtInr(pendingOrder.grossPaise)})`}
                            variant="primary"
                            loading={processing}
                            onPress={() => void confirmPayment()}
                          />
                          <Button label="Change Method" variant="outline" onPress={() => setPendingOrder(null)} />
                        </View>
                      </View>
                    )}
                  </View>
                ) : null}
              </Card>
            )}
          </View>
        ) : null}
        <Toast message={toast} onDismiss={() => setToast(null)} />
      </ScrollView>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, maxWidth: 860, width: '100%', alignSelf: 'center' },
  notesBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  netRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  gwCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  summaryBox: {
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#99F6E4',
    gap: 4
  },
  sumLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  sumLbl: { fontSize: 13, color: '#334155', fontWeight: '600', flex: 1 },
  sumVal: { fontSize: 14, color: '#0F2747', fontWeight: '800' }
});
