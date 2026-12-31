import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import jsQR from 'jsqr';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { LiveBusMap } from '@/components/LiveBusMap';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatNumber, formatStatusLabel } from '@/utils/format';

export default function TransportScreen() {
  const { activeInstitution, hasPermission, wsConnected } = useAuth();
  const { theme } = useTheme();

  const [routes, setRoutes] = useState<any[]>([]);
  const [boardings, setBoardings] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Add Route Form
  const [routeCode, setRouteCode] = useState('');
  const [routeName, setRouteName] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [stopsText, setStopsText] = useState('');

  // Delay update
  const [delayTarget, setDelayTarget] = useState<any>(null);
  const [delayMin, setDelayMin] = useState<number | null>(15);
  const [delayNote, setDelayNote] = useState('');

  // Boarding log
  const [selRouteId, setSelRouteId] = useState('');
  const [selPersonId, setSelPersonId] = useState('');
  const [direction, setDirection] = useState<'PICKUP' | 'DROP'>('PICKUP');
  const [stopName, setStopName] = useState('');

  // Bus QR boarding scanner (with live camera + Full-Screen Bus Mode)
  const [qrText, setQrText] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [busFullscreen, setBusFullscreen] = useState(false);
  const [busCamActive, setBusCamActive] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const busVideoRef = useRef<any>(null);
  const busCanvasRef = useRef<any>(null);
  const busStreamRef = useRef<any>(null);
  const busLoopRef = useRef<any>(null);
  const lastBusScanRef = useRef<{ val: string; ts: number }>({ val: '', ts: 0 });

  const stopBusCamera = useCallback(() => {
    if (busLoopRef.current) {
      cancelAnimationFrame(busLoopRef.current);
      busLoopRef.current = null;
    }
    if (busStreamRef.current) {
      for (const t of busStreamRef.current.getTracks?.() ?? []) t.stop();
      busStreamRef.current = null;
    }
    setBusCamActive(false);
  }, []);

  useEffect(() => () => stopBusCamera(), [stopBusCamera]);

  const startBusCamera = async () => {
    setErr(null);
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErr('Camera access requires HTTPS (or localhost) in a supported browser. You can still use USB/SRN input below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      busStreamRef.current = stream;
      setBusCamActive(true);
    } catch (e: any) {
      setErr(`Camera error: ${e?.message || 'Permission denied or HTTPS required.'}`);
    }
  };

  // Live GPS broadcasting
  const [trackingRouteId, setTrackingRouteId] = useState<string | null>(null);
  const [expandedMapId, setExpandedMapId] = useState<string | null>(null);
  const watchIdRef = useRef<number | null>(null);

  const isInsecureOrigin =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1';

  const scanBusQr = useCallback(async (overridePayload?: string) => {
    const clean = (overridePayload ?? qrText).trim();
    if (!activeInstitution || !selRouteId || !clean) {
      setErr('Select a bus route and scan/enter a student ID card QR or SRN.');
      return;
    }
    setScanBusy(true);
    setErr(null);
    setScanFeedback(null);
    try {
      const res = await apiRequest<any>('/api/v1/transport/boardings/scan-qr', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          route_id: selRouteId,
          qr_text: clean,
          direction,
          stop_name: stopName.trim()
        })
      });
      setQrText('');
      const msg = `🚌 ${res.person.full_name} marked ${formatStatusLabel(direction)} on ${res.route_code} — Parent notified via Bell!`;
      setScanFeedback({ ok: true, text: msg });
      setToast(msg);
      await loadAll(true);
    } catch (e: any) {
      const msg = e.message || 'Boarding scan failed';
      setScanFeedback({ ok: false, text: msg });
      setErr(msg);
    } finally {
      setScanBusy(false);
    }
  }, [activeInstitution, selRouteId, qrText, direction, stopName]);

  useEffect(() => {
    if (!busCamActive || Platform.OS !== 'web' || !busStreamRef.current) return;
    let cancelled = false;
    const videoEl = busVideoRef.current;
    if (!videoEl) return;
    videoEl.srcObject = busStreamRef.current;
    void videoEl.play?.().catch(() => {});
    const tick = () => {
      if (cancelled || !busStreamRef.current) return;
      const v = busVideoRef.current;
      const c = busCanvasRef.current;
      if (v && c && v.readyState >= 2) {
        c.width = v.videoWidth || 320;
        c.height = v.videoHeight || 240;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(v, 0, 0, c.width, c.height);
          const img = ctx.getImageData(0, 0, c.width, c.height);
          const code = jsQR(img.data, img.width, img.height);
          if (code?.data) {
            const now = Date.now();
            if (code.data !== lastBusScanRef.current.val || now - lastBusScanRef.current.ts > 4000) {
              lastBusScanRef.current = { val: code.data, ts: now };
              void scanBusQr(code.data);
            }
          }
        }
      }
      busLoopRef.current = requestAnimationFrame(tick);
    };
    busLoopRef.current = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (busLoopRef.current) cancelAnimationFrame(busLoopRef.current);
    };
  }, [busCamActive, scanBusQr]);

  const loadAll = useCallback(async (silent = false) => {
    if (!activeInstitution) return;
    if (!silent) setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [rRes, bRes, pRes] = await Promise.all([
        apiRequest<any>(`/api/v1/transport/routes${qs}`),
        apiRequest<any>(`/api/v1/transport/boardings${qs}`),
        apiRequest<any>(`/api/v1/people-lookup${qs}`).catch(() => ({ items: [] }))
      ]);
      setRoutes(rRes.items ?? []);
      setBoardings(bRes.items ?? []);
      setPeople(pRes.items ?? []);
      if (rRes.items?.length && !selRouteId) setSelRouteId(rRes.items[0].id);
      if (rRes.items?.length && !expandedMapId) setExpandedMapId(rRes.items[0].id);
    } catch (e: any) {
      if (!silent) setErr(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void loadAll();
    const timer = setInterval(() => {
      void loadAll(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [loadAll]);

  useEffect(() => {
    return () => {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && watchIdRef.current !== null) {
        navigator.geolocation?.clearWatch?.(watchIdRef.current);
      }
    };
  }, []);

  const pushGpsFix = async (routeId: string, coords: { latitude: number; longitude: number; speed?: number | null; heading?: number | null; accuracy?: number | null }) => {
    try {
      await apiRequest(`/api/v1/transport/routes/${routeId}/gps`, {
        method: 'POST',
        body: JSON.stringify({
          lat: coords.latitude,
          lng: coords.longitude,
          speed_kmph: coords.speed != null && coords.speed >= 0 ? Math.round(coords.speed * 3.6 * 10) / 10 : null,
          heading: coords.heading != null ? coords.heading : null,
          accuracy_m: coords.accuracy != null ? coords.accuracy : null,
          active: true
        })
      });
      await loadAll(true);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const sendPinOnce = (route: any) => {
    setErr(null);
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.geolocation) {
      setErr('GPS geolocation is not supported on this device/browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setExpandedMapId(route.id);
        void pushGpsFix(route.id, pos.coords);
        setToast(`📍 Live GPS pin sent for ${route.route_code}`);
      },
      (geoErr) =>
        setErr(
          isInsecureOrigin || String(geoErr.message || '').toLowerCase().includes('secure origin')
            ? 'Live browser GPS requires HTTPS (or http://localhost). Open via an HTTPS tunnel link on the bus device/phone to broadcast live GPS — students can still scan Pickup/Drop QR codes anytime below!'
            : `Location permission required: ${geoErr.message}`
        ),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const toggleLiveGps = (route: any) => {
    setErr(null);
    if (trackingRouteId === route.id) {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && watchIdRef.current !== null) {
        navigator.geolocation?.clearWatch?.(watchIdRef.current);
        watchIdRef.current = null;
      }
      setTrackingRouteId(null);
      void apiRequest(`/api/v1/transport/routes/${route.id}/gps/stop`, { method: 'POST', body: '{}' }).then(() => loadAll(true));
      setToast(`Stopped live GPS for ${route.route_code}`);
      return;
    }
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.geolocation) {
      setErr('GPS geolocation is not supported on this device/browser.');
      return;
    }
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
    }
    setTrackingRouteId(route.id);
    setExpandedMapId(route.id);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void pushGpsFix(route.id, pos.coords);
      },
      (geoErr) => {
        setErr(
          isInsecureOrigin || String(geoErr.message || '').toLowerCase().includes('secure origin')
            ? 'Live browser GPS requires HTTPS (or http://localhost). Open via an HTTPS tunnel link on the bus device/phone to broadcast live GPS.'
            : `GPS tracking error: ${geoErr.message}`
        );
        setTrackingRouteId(null);
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
    );
    setToast(`🟢 Live GPS broadcasting started for ${route.route_code}`);
  };

  const addRoute = async () => {
    if (!activeInstitution || !routeCode.trim() || !routeName.trim()) {
      setErr('Enter Route Code and Route Name.');
      return;
    }
    if (!vehicle.trim()) {
      setErr('Required (*): Enter a unique Vehicle / Bus Registration Number.');
      return;
    }
    if (routes.some((r) => String(r.vehicle_number ?? '').trim().toUpperCase() === vehicle.trim().toUpperCase())) {
      setErr(`Duplicate bus plate: ${vehicle.trim().toUpperCase()} is already assigned to an existing route.`);
      return;
    }
    if (driverName.trim().length < 2) {
      setErr('Required (*): Enter Driver Name.');
      return;
    }
    if (driverPhone.replace(/\D/g, '').length < 10) {
      setErr('Required (*): Enter valid 10-digit Driver Phone Number.');
      return;
    }
    try {
      await apiRequest('/api/v1/transport/routes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          route_code: routeCode.trim(),
          route_name: routeName.trim(),
          vehicle_number: vehicle.trim(),
          driver_name: driverName.trim(),
          driver_phone: driverPhone.trim(),
          stops: stopsText.split(',').map((s) => s.trim()).filter(Boolean)
        })
      });
      setRouteCode('');
      setRouteName('');
      setVehicle('');
      setDriverName('');
      setDriverPhone('');
      setStopsText('');
      setToast('Bus route added');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const updateRouteStatus = async (id: string, status: 'ON_TIME' | 'DELAYED' | 'COMPLETED') => {
    try {
      await apiRequest(`/api/v1/transport/routes/${id}/status`, {
        method: 'PUT',
        body: JSON.stringify({
          status,
          delay_minutes: status === 'DELAYED' ? (delayMin ?? 15) : 0,
          delay_note: status === 'DELAYED' ? delayNote.trim() || null : null
        })
      });
      setDelayTarget(null);
      setDelayNote('');
      setToast(status === 'DELAYED' ? 'Delay reported & alert raised' : `Route marked ${formatStatusLabel(status)}`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const logBoarding = async () => {
    if (!activeInstitution || !selRouteId || !selPersonId) {
      setErr('Choose a route and a student/staff member.');
      return;
    }
    try {
      await apiRequest('/api/v1/transport/boardings', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          route_id: selRouteId,
          person_id: selPersonId,
          direction,
          stop_name: stopName.trim()
        })
      });
      setStopName('');
      setToast(`${formatStatusLabel(direction)} boarding logged`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const canManage = hasPermission('scanner.bus') || hasPermission('settings.update');

  return (
    <AppShell
      title="Bus & Transport"
      subtitle="Routes, live delay alerts, driver contacts & pickup/drop boarding logs"
      headerRight={<Button label="Refresh" variant="outline" onPress={() => loadAll(false)} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      <View style={{ gap: 14 }}>
        {isInsecureOrigin ? (
          <Banner
            tone="info"
            message="Using HTTP LAN IP: browsers allow viewing live bus maps & QR Pickup/Drop scanning normally, but only allow broadcasting your phone's GPS sensor over HTTPS (or localhost). Use the HTTPS tunnel link when testing live GPS broadcast from a phone."
          />
        ) : null}
        {!wsConnected ? (
          <Banner
            tone="warning"
            message="Offline Mode / Sync pending — showing last cached GPS location until connection returns."
          />
        ) : null}
        <Card>
          <Text style={styles.secTitle}>Active Bus Routes ({routes.length})</Text>
          {loading ? (
            <LoadingView />
          ) : routes.length === 0 ? (
            <View style={{ padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', gap: 4 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F2747' }}>🚌 No Active Bus Routes for {activeInstitution?.name ?? 'this unit'}</Text>
              <Text style={{ color: '#64748B', fontSize: 12.5, textAlign: 'center' }}>
                {canManage ? 'Use "Add New Bus Route" below to create routes and enable live GPS tracking.' : 'Live GPS tracking will appear here once transport routes are added.'}
              </Text>
            </View>
          ) : (
            routes.map((r) => (
              <View key={r.id} style={styles.rowItem}>
                <View style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      🚌 {r.route_code} — {r.route_name}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#475569' }}>
                      Vehicle: {r.vehicle_number || '—'} · Driver: {r.driver_name || '—'} {r.driver_phone ? `(${r.driver_phone})` : ''}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      Stops: {(r.stops ?? []).join(' → ') || '—'} · Boardings today: {formatNumber(r.boardings_today)}
                    </Text>
                  </View>
                  <Badge
                    label={r.status === 'DELAYED' ? `Delayed ${r.delay_minutes}m` : formatStatusLabel(r.status)}
                    color={r.status === 'DELAYED' ? '#DC2626' : '#166534'}
                  />
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%' }}>
                  <Button
                    label={expandedMapId === r.id ? 'Hide Live Map' : '🗺 Live GPS Map'}
                    variant="outline"
                    onPress={() => setExpandedMapId((cur) => (cur === r.id ? null : r.id))}
                  />
                  {canManage ? (
                    <>
                      <Button
                        label={trackingRouteId === r.id ? '⏹ Stop Live GPS' : '📍 Start Live GPS'}
                        variant={trackingRouteId === r.id ? 'danger' : 'accent'}
                        onPress={() => toggleLiveGps(r)}
                      />
                      <Button label="📡 Send Pin Now" variant="outline" onPress={() => sendPinOnce(r)} />
                      <Button label="On Time" variant="outline" onPress={() => updateRouteStatus(r.id, 'ON_TIME')} />
                      <Button label="Report Delay" variant="danger" onPress={() => setDelayTarget(r)} />
                    </>
                  ) : null}
                </View>

                {expandedMapId === r.id ? (
                  <LiveBusMap
                    routeCode={r.route_code}
                    routeName={r.route_name}
                    lat={r.last_lat}
                    lng={r.last_lng}
                    speedKmph={r.last_speed_kmph}
                    updatedAt={r.gps_updated_at}
                    isLive={Boolean(r.gps_sharing_active)}
                  />
                ) : null}
              </View>
            ))
          )}
        </Card>

        {delayTarget ? (
          <Card style={{ borderColor: '#DC2626', borderWidth: 2 }}>
            <Text style={styles.secTitle}>Report Delay — {delayTarget.route_code}</Text>
            <NumberField label="Delay (Minutes)" value={delayMin} onChange={setDelayMin} />
            <FormField label="Reason / Note" value={delayNote} onChangeText={setDelayNote} placeholder="e.g. Heavy traffic near Ring Road" />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label="Broadcast Delay Alert" variant="danger" onPress={() => updateRouteStatus(delayTarget.id, 'DELAYED')} />
              <Button label="Cancel" variant="outline" onPress={() => setDelayTarget(null)} />
            </View>
          </Card>
        ) : null}

        {canManage && routes.length > 0 ? (
          <Card style={{ borderColor: '#0D9488', borderWidth: 1.5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>📷 Bus QR Boarding Scanner (Automatic Parent Alerts)</Text>
              <Button
                label={busFullscreen ? 'Exit Full Screen' : '⛶ Full-Screen Bus Mode'}
                variant="outline"
                onPress={() => setBusFullscreen((v) => !v)}
              />
            </View>
            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 8 }}>
              Students scan their ID card QR inside the bus on Pickup &amp; Drop. Linked Parents immediately receive a 🔔 Bell alert!
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {routes.map((r) => (
                <Pressable
                  key={r.id}
                  onPress={() => setSelRouteId(r.id)}
                  style={[styles.chip, selRouteId === r.id && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: selRouteId === r.id ? '#FFFFFF' : '#334155' }}>{r.route_code}</Text>
                </Pressable>
              ))}
              {(['PICKUP', 'DROP'] as const).map((d) => (
                <Pressable
                  key={d}
                  onPress={() => setDirection(d)}
                  style={[styles.chip, direction === d && { backgroundColor: theme.accent, borderColor: theme.accent }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: direction === d ? '#FFFFFF' : '#334155' }}>
                    {d === 'PICKUP' ? '🟢 Pickup Scan' : '🔵 Drop Scan'}
                  </Text>
                </Pressable>
              ))}
              <Button
                label={busCamActive ? '⏹ Stop Camera' : '📷 Start Camera'}
                variant={busCamActive ? 'danger' : 'primary'}
                onPress={() => (busCamActive ? stopBusCamera() : void startBusCamera())}
              />
            </View>
            {busCamActive && Platform.OS === 'web' ? (
              <View style={{ marginBottom: 10, borderRadius: 10, overflow: 'hidden', borderWidth: 2, borderColor: '#0D9488', maxWidth: 380 }}>
                {React.createElement('video', { ref: busVideoRef, playsInline: true, muted: true, style: { width: '100%', display: 'block' } })}
                {React.createElement('canvas', { ref: busCanvasRef, style: { display: 'none' } })}
              </View>
            ) : null}
            {scanFeedback ? (
              <Banner tone={scanFeedback.ok ? 'success' : 'error'} message={scanFeedback.text} />
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 10 }}>
              <View style={{ flex: 2, minWidth: 220 }}>
                <FormField label="Scan Student ID QR or Enter SRN" value={qrText} onChangeText={setQrText} placeholder="Scan QR code or type SRN20260001" />
              </View>
              <View style={{ flex: 1, minWidth: 160 }}>
                <FormField label="Stop Name (optional)" value={stopName} onChangeText={setStopName} placeholder="e.g. City Circle" />
              </View>
              <View style={{ marginBottom: 12 }}>
                <Button label={`Scan & Mark ${formatStatusLabel(direction)}`} variant="accent" loading={scanBusy} onPress={() => void scanBusQr()} />
              </View>
            </View>
          </Card>
        ) : null}

        <Modal visible={busFullscreen} animationType="slide" onRequestClose={() => setBusFullscreen(false)}>
          <View style={{ flex: 1, backgroundColor: '#0B1A2E', padding: 20, justifyContent: 'center', gap: 14 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: '#FFFFFF', fontSize: 20, fontWeight: '900' }}>
                🚌 Bus {routes.find((r) => r.id === selRouteId)?.route_code || ''} — {direction}
              </Text>
              <Button label="Exit Full Screen" variant="danger" onPress={() => setBusFullscreen(false)} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label="🟢 Pickup Scan" variant={direction === 'PICKUP' ? 'accent' : 'outline'} onPress={() => setDirection('PICKUP')} />
              <Button label="🔵 Drop Scan" variant={direction === 'DROP' ? 'accent' : 'outline'} onPress={() => setDirection('DROP')} />
              <Button label={busCamActive ? 'Stop Camera' : 'Start Camera'} variant={busCamActive ? 'danger' : 'primary'} onPress={() => (busCamActive ? stopBusCamera() : void startBusCamera())} />
            </View>
            {scanFeedback ? <Banner tone={scanFeedback.ok ? 'success' : 'error'} message={scanFeedback.text} /> : null}
            <FormField label="" value={qrText} onChangeText={setQrText} placeholder="Scan Student ID QR or enter SRN..." />
            <Button label={`Scan & Mark ${formatStatusLabel(direction)}`} variant="accent" size="lg" loading={scanBusy} onPress={() => void scanBusQr()} />
          </View>
        </Modal>

        {canManage && routes.length > 0 && people.length > 0 ? (
          <Card>
            <Text style={styles.secTitle}>Manual Backup: Log Pickup / Drop Boarding</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {routes.map((r) => (
                <Pressable
                  key={r.id}
                  onPress={() => setSelRouteId(r.id)}
                  style={[styles.chip, selRouteId === r.id && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: selRouteId === r.id ? '#FFFFFF' : '#334155' }}>{r.route_code}</Text>
                </Pressable>
              ))}
              {(['PICKUP', 'DROP'] as const).map((d) => (
                <Pressable
                  key={d}
                  onPress={() => setDirection(d)}
                  style={[styles.chip, direction === d && { backgroundColor: theme.accent, borderColor: theme.accent }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: direction === d ? '#FFFFFF' : '#334155' }}>{formatStatusLabel(d)}</Text>
                </Pressable>
              ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {people.slice(0, 12).map((p) => (
                <Pressable
                  key={p.id}
                  onPress={() => setSelPersonId(p.id)}
                  style={[styles.chip, selPersonId === p.id && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: selPersonId === p.id ? '#FFFFFF' : '#334155' }}>{p.full_name}</Text>
                </Pressable>
              ))}
            </View>
            <FormField label="Stop Name (optional)" value={stopName} onChangeText={setStopName} placeholder="e.g. City Circle" />
            <Button label="Record Boarding" variant="accent" onPress={logBoarding} />
          </Card>
        ) : null}

        <Card>
          <Text style={styles.secTitle}>Today&apos;s Boarding Logs ({boardings.length})</Text>
          {boardings.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No bus boardings recorded today.</Text>
          ) : (
            boardings.map((b) => (
              <View key={b.id} style={styles.rowItem}>
                <Text style={{ fontWeight: '700', color: '#0F172A', flex: 1, minWidth: 180 }}>
                  {b.person_name} ({b.route_code}) · {b.stop_name || 'Main Stop'}
                </Text>
                <Badge label={formatStatusLabel(b.direction)} color={b.direction === 'PICKUP' ? '#0D9488' : '#4F46E5'} />
              </View>
            ))
          )}
        </Card>

        {canManage ? (
          <Card>
            <Text style={styles.secTitle}>Add New Bus Route</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 130 }}><FormField label="Route Code" required value={routeCode} onChangeText={setRouteCode} placeholder="R-02" /></View>
              <View style={{ flex: 2, minWidth: 180 }}><FormField label="Route Name" required value={routeName} onChangeText={setRouteName} placeholder="North Extension Express" /></View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 140 }}><FormField label="Vehicle Number" required value={vehicle} onChangeText={setVehicle} placeholder="e.g. KA-22-F-5678 (unique)" /></View>
              <View style={{ flex: 1, minWidth: 140 }}><FormField label="Driver Name" required value={driverName} onChangeText={setDriverName} placeholder="e.g. Mahesh Naik" /></View>
              <View style={{ flex: 1, minWidth: 190 }}><PhoneField label="Driver Phone" required value={driverPhone} onChangeDigits={setDriverPhone} /></View>
            </View>
            <FormField label="Stops (comma-separated)" value={stopsText} onChangeText={setStopsText} placeholder="Stop A, Stop B, Campus Gate" />
            <Button label="Create Route" variant="primary" onPress={addRoute} />
          </Card>
        ) : null}
      </View>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  rowItem: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  }
});
