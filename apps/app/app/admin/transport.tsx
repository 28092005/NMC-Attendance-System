import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import jsQR from 'jsqr';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { LiveBusMap } from '@/components/LiveBusMap';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatNumber, formatStatusLabel } from '@/utils/format';

export default function TransportScreen() {
  const { activeInstitution, hasPermission, wsConnected, user } = useAuth();
  const { theme } = useTheme();

  const [routes, setRoutes] = useState<any[]>([]);
  const [boardings, setBoardings] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [staffList, setStaffList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Add Route Form
  const [routeCode, setRouteCode] = useState('');
  const [routeName, setRouteName] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [driverUserId, setDriverUserId] = useState<string | null>(null);
  const [gpsDeviceId, setGpsDeviceId] = useState('');
  const [stopsText, setStopsText] = useState('');

  // Per-Bus Driver / Hardware GPS Binding panel
  const [bindRouteId, setBindRouteId] = useState<string | null>(null);
  const [bindDriverUserId, setBindDriverUserId] = useState<string | null>(null);
  const [bindDeviceId, setBindDeviceId] = useState('');
  const [savingBind, setSavingBind] = useState(false);

  const deviceSessionRef = useRef<string>(
    (() => {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.sessionStorage) {
        const existing = window.sessionStorage.getItem('bus_gps_device_session_id');
        if (existing) return existing;
        const created = `web-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
        window.sessionStorage.setItem('bus_gps_device_session_id', created);
        return created;
      }
      return `dev-${Math.random().toString(36).slice(2, 10)}`;
    })()
  );

  // Delay update
  const [delayTarget, setDelayTarget] = useState<any>(null);
  const [delayMin, setDelayMin] = useState<number | null>(15);
  const [delayNote, setDelayNote] = useState('');

  // Edit Route Modal
  const [editRoute, setEditRoute] = useState<any | null>(null);
  const [editRouteForm, setEditRouteForm] = useState({
    route_code: '',
    route_name: '',
    vehicle_number: '',
    driver_name: '',
    driver_phone: '',
    stops_text: ''
  });
  const [savingRouteEdit, setSavingRouteEdit] = useState(false);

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
  const busQrCaptureRef = useRef<any>(null);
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
    const hasGetUserMedia =
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia);

    if (!hasGetUserMedia) {
      const insecureHttp =
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        window.isSecureContext === false;
      setErr(
        insecureHttp
          ? 'Browser blocks live camera on plain HTTP LAN links. Open https://' + window.location.hostname + ':8443' + window.location.pathname + ' or use http://localhost:8090.'
          : 'Camera access is unavailable in this browser. You can still use "📱 Snap QR Photo" or USB/SRN input below.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      busStreamRef.current = stream;
      setBusCamActive(true);
    } catch (e: any) {
      setErr(
        e?.name === 'NotAllowedError'
          ? 'Camera permission blocked. Allow camera in browser bar OR tap "Snap QR Photo" below.'
          : e?.name === 'NotFoundError'
            ? 'No camera device detected. Tap "Snap QR Photo" or enter SRN manually.'
            : `Camera error: ${e?.message || 'Permission denied or HTTPS required.'}`
      );
    }
  };

  const handleBusQrPhoto = (e: any) => {
    const file = e?.target?.files?.[0];
    if (!file || Platform.OS !== 'web') return;
    setErr(null);
    const objUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      try {
        const w = Math.min(1200, img.naturalWidth || img.width || 800);
        const h = Math.min(1200, img.naturalHeight || img.height || 800);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const imgData = ctx.getImageData(0, 0, w, h);
          const code = jsQR(imgData.data, imgData.width, imgData.height);
          if (code?.data) {
            void scanBusQr(code.data);
          } else {
            setErr('No QR code detected in that photo. Retake closer in bright light or type SRN manually.');
          }
        }
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      setErr('Could not read the selected image.');
    };
    img.src = objUrl;
    e.target.value = '';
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
      const [rRes, bRes, pRes, sRes] = await Promise.all([
        apiRequest<any>(`/api/v1/transport/routes${qs}`),
        apiRequest<any>(`/api/v1/transport/boardings${qs}`),
        apiRequest<any>(`/api/v1/people-lookup${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/staff-directory${qs}&roleFilter=DRIVER`).catch(() => ({ items: [] }))
      ]);
      setRoutes(rRes.items ?? []);
      setBoardings(bRes.items ?? []);
      setPeople(pRes.items ?? []);
      setStaffList(sRes.items ?? []);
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
          active: true,
          device_session_id: deviceSessionRef.current
        })
      });
      await loadAll(true);
    } catch (e: any) {
      if (trackingRouteId === routeId && watchIdRef.current !== null && Platform.OS === 'web' && typeof navigator !== 'undefined') {
        navigator.geolocation?.clearWatch?.(watchIdRef.current);
        watchIdRef.current = null;
        setTrackingRouteId(null);
      }
      setErr(e.message);
    }
  };

  const sendPinOnce = (route: any) => {
    setErr(null);
    if (trackingRouteId && trackingRouteId !== route.id) {
      const activeRt = routes.find((x) => x.id === trackingRouteId);
      setErr(`This browser/laptop is currently broadcasting Live GPS for ${activeRt?.route_code ?? 'another route'}. Stop it first, or send ${route.route_code}'s pin from ${route.route_code}'s own bus device / driver login.`);
      return;
    }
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
    if (trackingRouteId && trackingRouteId !== route.id) {
      const activeRt = routes.find((x) => x.id === trackingRouteId);
      setErr(
        `Single-Device GPS Guard: This laptop/browser is already streaming Live GPS for ${activeRt?.route_code ?? 'another route'}. In real time, each bus uses its own Driver phone or Bus GPS device — stop ${activeRt?.route_code ?? 'the active route'} before switching here.`
      );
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
          driver_user_id: driverUserId,
          gps_device_id: gpsDeviceId.trim() || null,
          stops: stopsText.split(',').map((s) => s.trim()).filter(Boolean)
        })
      });
      setRouteCode('');
      setRouteName('');
      setVehicle('');
      setDriverName('');
      setDriverPhone('');
      setDriverUserId(null);
      setGpsDeviceId('');
      setStopsText('');
      setToast('Bus route added with unique Bus GPS Telemetry key!');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const saveBinding = async (routeId: string) => {
    setSavingBind(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/transport/routes/${routeId}/binding`, {
        method: 'PUT',
        body: JSON.stringify({
          driver_user_id: bindDriverUserId,
          gps_device_id: bindDeviceId.trim() || null
        })
      });
      setBindRouteId(null);
      setToast('Updated Bus Driver & GPS Device binding cleanly.');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingBind(false);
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

  const isTransportAdmin = Boolean(
    user?.isSuperAdmin ||
    user?.isTenantAdmin ||
    user?.isUnitAdmin ||
    hasPermission('transport.manage') ||
    hasPermission('institutions.update')
  );
  const canOperateBus = Boolean(
    isTransportAdmin ||
    hasPermission('scanner.bus') ||
    hasPermission('transport.operate')
  );
  const driverHasOwnRoute = routes.some((x) => x.driver_user_id && x.driver_user_id === user?.id);
  const canOperateRoute = (r: any): boolean => {
    if (isTransportAdmin) return true;
    if (!canOperateBus) return false;
    if (driverHasOwnRoute) return r.driver_user_id === user?.id;
    return !r.driver_user_id || r.driver_user_id === user?.id;
  };
  const operatedRoutes = routes.filter(canOperateRoute);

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
                {isTransportAdmin ? 'Use "Add New Bus Route" below to create routes and enable live GPS tracking.' : 'Live GPS tracking will appear here once transport routes are added.'}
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
                    <Text style={{ fontSize: 11.5, color: '#0F766E', fontWeight: '700' }}>
                      Bus Device: {r.gps_device_id || 'Unbound'} · Driver Login: {r.driver_username ? `@${r.driver_username}` : 'Not bound'}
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
                  {canOperateRoute(r) ? (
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
                  {isTransportAdmin ? (
                    <>
                      <Button
                        label="Edit Route"
                        variant="outline"
                        onPress={() => {
                          setEditRoute(r);
                          setEditRouteForm({
                            route_code: r.route_code || '',
                            route_name: r.route_name || '',
                            vehicle_number: r.vehicle_number || '',
                            driver_name: r.driver_name || '',
                            driver_phone: String(r.driver_phone || '').replace(/^\+91-?/, '').replace(/\D/g, '').slice(-10),
                            stops_text: Array.isArray(r.stops) ? r.stops.join(', ') : ''
                          });
                        }}
                      />
                      <Button
                        label={bindRouteId === r.id ? 'Close Binding' : '⚙ Bind Driver / Device'}
                        variant="outline"
                        onPress={() => {
                          if (bindRouteId === r.id) {
                            setBindRouteId(null);
                          } else {
                            setBindRouteId(r.id);
                            setBindDriverUserId(r.driver_user_id ?? null);
                            setBindDeviceId(r.gps_device_id ?? '');
                          }
                        }}
                      />
                    </>
                  ) : null}
                </View>

                {isTransportAdmin && bindRouteId === r.id ? (
                  <View style={{ width: '100%', padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', gap: 8 }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>
                      Per-Bus GPS Hardware &amp; Driver Binding ({r.route_code})
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#475569' }}>
                      Bind this bus to its own Driver login and/or installed GPS tablet ID so multiple buses never overwrite each other.
                    </Text>
                    <FormField
                      label="Installed Bus GPS Device / Tablet ID"
                      value={bindDeviceId}
                      onChangeText={setBindDeviceId}
                      placeholder={`e.g. BUS-${r.route_code}-DEV`}
                    />
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#334155' }}>Assigned Bus Driver Login (Bus Driver role only):</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      <Pressable
                        onPress={() => setBindDriverUserId(null)}
                        style={[styles.chip, bindDriverUserId === null && { backgroundColor: '#475569', borderColor: '#475569' }]}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: bindDriverUserId === null ? '#FFFFFF' : '#334155' }}>None</Text>
                      </Pressable>
                      {staffList.map((st) => (
                        <Pressable
                          key={`bd-${st.id}`}
                          onPress={() => setBindDriverUserId(st.id)}
                          style={[styles.chip, bindDriverUserId === st.id && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '700', color: bindDriverUserId === st.id ? '#FFFFFF' : '#334155' }}>
                            🚌 {st.full_name} (@{st.username})
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    {staffList.length === 0 ? (
                      <Text style={{ fontSize: 11.5, color: '#B45309' }}>
                        No active Bus Driver accounts found in this unit. Create or assign a user with the Bus Driver role in Users &amp; Resets.
                      </Text>
                    ) : null}
                    {r.gps_ingest_key ? (
                      <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7', gap: 3 }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#065F46' }}>
                          IN-BUS GPS HARDWARE / TABLET TELEMETRY ENDPOINT (POST):
                        </Text>
                        <Text style={{ fontSize: 11.5, color: '#0F2747' }} selectable>
                          {API_BASE_URL}/api/v1/transport/device-ping · route_id: {r.id} · x-bus-device-key: {r.gps_ingest_key}
                        </Text>
                      </View>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button label="Save Bus Binding" variant="accent" loading={savingBind} onPress={() => void saveBinding(r.id)} />
                      <Button label="Cancel" variant="outline" onPress={() => setBindRouteId(null)} />
                    </View>
                  </View>
                ) : null}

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

        {canOperateBus && operatedRoutes.length > 0 ? (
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
              {operatedRoutes.map((r) => (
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
              {Platform.OS === 'web' ? (
                <>
                  <input ref={busQrCaptureRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handleBusQrPhoto} />
                  <Button label="📱 Snap QR Photo" variant="outline" onPress={() => busQrCaptureRef.current?.click()} />
                </>
              ) : null}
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button label="🟢 Pickup Scan" variant={direction === 'PICKUP' ? 'accent' : 'outline'} onPress={() => setDirection('PICKUP')} />
              <Button label="🔵 Drop Scan" variant={direction === 'DROP' ? 'accent' : 'outline'} onPress={() => setDirection('DROP')} />
              <Button label={busCamActive ? 'Stop Camera' : 'Start Camera'} variant={busCamActive ? 'danger' : 'primary'} onPress={() => (busCamActive ? stopBusCamera() : void startBusCamera())} />
              {Platform.OS === 'web' ? (
                <Button label="📱 Snap QR Photo" variant="outline" onPress={() => busQrCaptureRef.current?.click()} />
              ) : null}
            </View>
            {scanFeedback ? <Banner tone={scanFeedback.ok ? 'success' : 'error'} message={scanFeedback.text} /> : null}
            <FormField label="" value={qrText} onChangeText={setQrText} placeholder="Scan Student ID QR or enter SRN..." />
            <Button label={`Scan & Mark ${formatStatusLabel(direction)}`} variant="accent" size="lg" loading={scanBusy} onPress={() => void scanBusQr()} />
          </View>
        </Modal>

        {canOperateBus && operatedRoutes.length > 0 && people.length > 0 ? (
          <Card>
            <Text style={styles.secTitle}>Manual Backup: Log Pickup / Drop Boarding</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {operatedRoutes.map((r) => (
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

        {isTransportAdmin ? (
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
            <FormField label="Bus GPS Device / Tablet ID (Optional, Unique per Bus)" value={gpsDeviceId} onChangeText={setGpsDeviceId} placeholder="e.g. BUS-02-TRACKER" />
            <View style={{ marginBottom: 10, gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Bind Bus Driver Login (Bus Driver role only, Optional):</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Pressable
                  onPress={() => setDriverUserId(null)}
                  style={[styles.chip, driverUserId === null && { backgroundColor: '#475569', borderColor: '#475569' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: driverUserId === null ? '#FFFFFF' : '#334155' }}>None</Text>
                </Pressable>
                {staffList.map((st) => (
                  <Pressable
                    key={`add-drv-${st.id}`}
                    onPress={() => setDriverUserId(st.id)}
                    style={[styles.chip, driverUserId === st.id && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: driverUserId === st.id ? '#FFFFFF' : '#334155' }}>
                      🚌 {st.full_name} (@{st.username})
                    </Text>
                  </Pressable>
                ))}
              </View>
              {staffList.length === 0 ? (
                <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                  No users with the Bus Driver role yet — you can bind a driver later via ⚙ Bind Driver / Device.
                </Text>
              ) : null}
            </View>
            <FormField label="Stops (comma-separated)" value={stopsText} onChangeText={setStopsText} placeholder="Stop A, Stop B, Campus Gate" />
            <Button label="Create Route" variant="primary" onPress={addRoute} />
          </Card>
        ) : null}
      </View>

      <Modal visible={Boolean(editRoute)} transparent animationType="fade" onRequestClose={() => setEditRoute(null)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 16 }} onPress={() => setEditRoute(null)}>
          <Pressable style={{ width: '100%', maxWidth: 520, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 20, gap: 10 }} onPress={() => {}}>
            <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747' }}>
              Edit Bus Route — {editRoute?.route_code}
            </Text>
            <FormField label="Route Code" required value={editRouteForm.route_code} onChangeText={(v) => setEditRouteForm((c) => ({ ...c, route_code: v.toUpperCase() }))} />
            <FormField label="Route Name" required value={editRouteForm.route_name} onChangeText={(v) => setEditRouteForm((c) => ({ ...c, route_name: v }))} />
            <FormField label="Vehicle Number" value={editRouteForm.vehicle_number} onChangeText={(v) => setEditRouteForm((c) => ({ ...c, vehicle_number: v }))} />
            <FormField label="Driver Name" value={editRouteForm.driver_name} onChangeText={(v) => setEditRouteForm((c) => ({ ...c, driver_name: v }))} />
            <PhoneField label="Driver Phone" value={editRouteForm.driver_phone} onChangeDigits={(d) => setEditRouteForm((c) => ({ ...c, driver_phone: d }))} />
            <FormField label="Stops (comma-separated)" value={editRouteForm.stops_text} onChangeText={(v) => setEditRouteForm((c) => ({ ...c, stops_text: v }))} />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <Button label="Cancel" variant="outline" onPress={() => setEditRoute(null)} />
              <Button
                label="Save Changes"
                variant="primary"
                loading={savingRouteEdit}
                onPress={async () => {
                  if (!editRoute) return;
                  setSavingRouteEdit(true);
                  setErr(null);
                  try {
                    await apiRequest(`/api/v1/transport/routes/${editRoute.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        route_code: editRouteForm.route_code.trim(),
                        route_name: editRouteForm.route_name.trim(),
                        vehicle_number: editRouteForm.vehicle_number.trim(),
                        driver_name: editRouteForm.driver_name.trim(),
                        driver_phone: editRouteForm.driver_phone ? `+91-${editRouteForm.driver_phone}` : '',
                        stops: editRouteForm.stops_text.split(',').map((s) => s.trim()).filter(Boolean)
                      })
                    });
                    setToast(`Updated route ${editRouteForm.route_code}`);
                    setEditRoute(null);
                    await loadAll(false);
                  } catch (e: any) {
                    setErr(e?.message || 'Failed to update bus route.');
                  } finally {
                    setSavingRouteEdit(false);
                  }
                }}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>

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
