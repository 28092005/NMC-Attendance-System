import React from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

export interface LiveBusMapProps {
  routeCode: string;
  routeName: string;
  lat: number | null | undefined;
  lng: number | null | undefined;
  speedKmph?: number | null;
  updatedAt?: string | null;
  isLive?: boolean;
  height?: number;
}

export function LiveBusMap({
  routeCode,
  routeName,
  lat,
  lng,
  speedKmph,
  updatedAt,
  isLive,
  height = 210
}: LiveBusMapProps) {
  const hasCoords =
    lat !== null && lat !== undefined && lng !== null && lng !== undefined && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));

  if (!hasCoords) {
    return (
      <View style={[styles.emptyBox, { minHeight: Math.max(150, height - 30) }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          <View style={[styles.livePill, styles.liveOff]}>
            <View style={[styles.dot, { backgroundColor: '#F59E0B' }]} />
            <Text style={{ fontSize: 11, fontWeight: '800', color: '#92400E' }}>MAP READY · WAITING FOR FIRST GPS PING</Text>
          </View>
          <Pressable
            onPress={() => {
              const url = `https://www.openstreetmap.org/#map=13/15.8497/74.4977`;
              if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
            }}
            style={styles.gmapsBtn}
          >
            <Text style={{ fontSize: 11, fontWeight: '800', color: '#0F2747' }}>Open Area Map ↗</Text>
          </Pressable>
        </View>
        <View style={{ width: '100%', height: Math.max(140, height - 55), borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: '#CBD5E1', position: 'relative', backgroundColor: '#E2E8F0' }}>
          {Platform.OS === 'web'
            ? React.createElement('iframe', {
                title: `Route Area Map ${routeCode}`,
                src: 'https://www.openstreetmap.org/export/embed.html?bbox=74.45%2C15.81%2C74.56%2C15.90&layer=mapnik',
                style: { width: '100%', height: '100%', border: 0, opacity: 0.85 },
                loading: 'lazy',
                referrerPolicy: 'no-referrer-when-downgrade'
              })
            : null}
        </View>
        <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 6 }}>
          📡 Route <Text style={{ fontWeight: '800', color: '#0F2747' }}>{routeCode} ({routeName})</Text> live pin will appear on this map as soon as the bus phone broadcasts GPS over HTTPS.
        </Text>
      </View>
    );
  }

  const nLat = Number(lat);
  const nLng = Number(lng);
  const delta = 0.008;
  const osmUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${nLng - delta},${nLat - delta},${nLng + delta},${nLat + delta}&layer=mapnik&marker=${nLat},${nLng}`;
  const gmapsUrl = `https://www.google.com/maps?q=${nLat},${nLng}`;
  const updatedTxt = updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
    : '—';

  return (
    <View style={styles.wrap}>
      <View style={styles.statusStrip}>
        <View style={[styles.livePill, isLive ? styles.liveOn : styles.liveOff]}>
          <View style={[styles.dot, { backgroundColor: isLive ? '#16A34A' : '#64748B' }]} />
          <Text style={{ fontSize: 11, fontWeight: '800', color: isLive ? '#166534' : '#475569' }}>
            {isLive ? 'LIVE GPS' : 'Last Known'}
          </Text>
        </View>
        <Text style={styles.metaTxt}>
          {nLat.toFixed(5)}, {nLng.toFixed(5)}
          {speedKmph != null && Number.isFinite(Number(speedKmph)) ? ` · ${Math.round(Number(speedKmph))} km/h` : ''}
          {` · Updated ${updatedTxt}`}
        </Text>
        <Pressable
          onPress={() => {
            if (Platform.OS === 'web' && typeof window !== 'undefined') {
              window.open(gmapsUrl, '_blank', 'noopener,noreferrer');
            } else {
              void Linking.openURL(gmapsUrl);
            }
          }}
          style={styles.gmapsBtn}
        >
          <Text style={{ fontSize: 11, fontWeight: '800', color: '#0F2747' }}>Open Google Maps ↗</Text>
        </Pressable>
      </View>

      {Platform.OS === 'web' ? (
        <View style={{ width: '100%', height, borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: '#CBD5E1' }}>
          {React.createElement('iframe', {
            title: `Live GPS Map ${routeCode}`,
            src: osmUrl,
            style: { width: '100%', height: '100%', border: 0 },
            loading: 'lazy',
            referrerPolicy: 'no-referrer-when-downgrade'
          })}
        </View>
      ) : (
        <View style={[styles.emptyBox, { paddingVertical: 14 }]}>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F2747' }}>
            📍 {routeCode}: {nLat.toFixed(5)}, {nLng.toFixed(5)} — tap &quot;Open Google Maps ↗&quot; above to view live pin.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', gap: 6, marginTop: 8 },
  emptyBox: {
    width: '100%',
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    padding: 12,
    marginTop: 8
  },
  statusStrip: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
  liveOn: { backgroundColor: '#DCFCE7', borderColor: '#86EFAC' },
  liveOff: { backgroundColor: '#F1F5F9', borderColor: '#CBD5E1' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  metaTxt: { fontSize: 11, fontWeight: '600', color: '#475569', flex: 1, minWidth: 150 },
  gmapsBtn: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#0F2747', backgroundColor: '#FFFFFF' }
});
