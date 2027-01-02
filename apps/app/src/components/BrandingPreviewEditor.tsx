import React from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { FIXED_SCAN_COLORS } from '@campus/shared';
import { API_BASE_URL } from '@/api/client';
import { Badge, Button, FormField, ToggleRow } from '@/components/ui';

export interface BrandingState {
  primary_color: string;
  accent_color: string;
  surface_color: string;
  text_color: string;
  layout_mode: 'CARD' | 'COMPACT';
  show_logo_in_header: boolean;
  show_name_in_header: boolean;
  logo_object_key: string | null;
  favicon_object_key: string | null;
  background_image_key?: string | null;
  background_opacity?: number;
}

const ACCENT_PRESETS = [
  { key: 'gold', label: 'Gold', desc: 'Warm metallic gold highlight', primary: '#0F2747', accent: '#B45309', swatch: '#D97706' },
  { key: 'silver', label: 'Silver', desc: 'Cool slate professional tone', primary: '#1E293B', accent: '#475569', swatch: '#94A3B8' },
  { key: 'teal', label: 'Teal', desc: 'Modern campus emerald-teal', primary: '#0A192F', accent: '#0D9488', swatch: '#14B8A6' },
  { key: 'royal', label: 'Royal', desc: 'Vibrant indigo & violet', primary: '#1E1B4B', accent: '#4F46E5', swatch: '#6366F1' }
] as const;

function ColorPickerRow({
  label,
  value,
  onChange
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  return (
    <View style={{ flex: 1, minWidth: 200, marginBottom: 10 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
        {Platform.OS === 'web' ? (
          // @ts-ignore web-only native colour swatch
          <input
            type="color"
            value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#0F2747'}
            onChange={(e: any) => onChange(e.target.value)}
            style={{
              width: 50,
              height: 44,
              padding: 2,
              borderRadius: 8,
              border: '1px solid #CBD5E1',
              cursor: 'pointer',
              backgroundColor: '#FFFFFF'
            }}
          />
        ) : (
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 8,
              backgroundColor: /^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#0F2747',
              borderWidth: 1,
              borderColor: '#CBD5E1'
            }}
          />
        )}
        <View style={{ flex: 1 }}>
          <FormField label="" value={value} onChangeText={onChange} placeholder="#0F2747" style={{ marginBottom: 0 }} />
        </View>
      </View>
    </View>
  );
}

/**
 * Single shared Branding & Live Preview editor used identically by BOTH:
 * - Organization Admin (/admin/branding and /:slug/branding)
 * - Super Admin (/super/tenants/:slug)
 */
export function BrandingPreviewEditor({
  orgName,
  orgShortName,
  orgTagline,
  portalSlug,
  value,
  onChange,
  onUpload,
  onRemove,
  documents = [],
  platformBackgroundKey = null,
  uploading,
  docCount = 0,
  onSave,
  saveLabel = 'Save & Apply Branding',
  saving = false,
  readOnly = false
}: {
  orgName: string;
  orgShortName?: string | null;
  orgTagline?: string | null;
  portalSlug?: string | null;
  value: BrandingState;
  onChange: (next: BrandingState) => void;
  onUpload: (kind: 'logo' | 'favicon' | 'background' | 'document', file: any) => void;
  onRemove?: (kind: 'logo' | 'favicon' | 'background' | 'document', docId?: string) => void;
  documents?: Array<{ id: string; title: string; size_bytes?: number }>;
  platformBackgroundKey?: string | null;
  uploading: string | null;
  docCount?: number;
  onSave: () => void;
  saveLabel?: string;
  saving?: boolean;
  readOnly?: boolean;
}) {
  const logoUrl = value.logo_object_key
    ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(value.logo_object_key)}`
    : null;
  const faviconUrl = value.favicon_object_key
    ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(value.favicon_object_key)}`
    : null;
  const activeBgKey = value.background_image_key || platformBackgroundKey || null;
  const bgUrl = activeBgKey
    ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(activeBgKey)}`
    : null;
  const bgOpacity = Math.max(0.05, Math.min(1, Number(value.background_opacity ?? 0.22)));

  const displayName = orgName || 'Campus Portal';
  const greetingName = orgShortName || displayName;
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <View style={styles.columns}>
      {/* LEFT: Identical Controls for Both Admin and Super Admin */}
      {!readOnly ? (
      <View style={styles.leftCol}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>1. Identity, Logo, Favicon & Documents</Text>
          <Button label={saveLabel} variant="accent" loading={saving} onPress={onSave} />
        </View>

        <View style={styles.uploadGrid}>
          <View style={styles.uploadBox}>
            <Text style={styles.uploadLabel}>Organization Logo (optional)</Text>
            <Text style={styles.uploadHint}>PNG, JPG, WebP, or SVG · max 2 MB · 512×512px recommended. PDF not allowed.</Text>
            {Platform.OS === 'web' ? (
              // @ts-ignore web-only native file input
              <input
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"
                disabled={uploading === 'logo'}
                onChange={(e: any) => onUpload('logo', e.target.files?.[0])}
                style={{ marginTop: 8 }}
              />
            ) : null}
            {value.logo_object_key ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                <Text style={[styles.okText, { flex: 1 }]}>✓ Logo uploaded</Text>
                {onRemove ? (
                  <Pressable onPress={() => onRemove('logo')} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#DC2626' }}>Remove Logo</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>

          <View style={styles.uploadBox}>
            <Text style={styles.uploadLabel}>Browser Favicon (optional)</Text>
            <Text style={styles.uploadHint}>PNG or ICO · max 256 KB · 32×32 or 48×48px square. PDF not allowed.</Text>
            {Platform.OS === 'web' ? (
              // @ts-ignore web-only native file input
              <input
                type="file"
                accept=".png,.ico,image/png,image/x-icon"
                disabled={uploading === 'favicon'}
                onChange={(e: any) => onUpload('favicon', e.target.files?.[0])}
                style={{ marginTop: 8 }}
              />
            ) : null}
            {value.favicon_object_key ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                <Text style={[styles.okText, { flex: 1 }]}>✓ Favicon uploaded</Text>
                {onRemove ? (
                  <Pressable onPress={() => onRemove('favicon')} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#DC2626' }}>Remove Favicon</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        <View style={[styles.uploadBox, { marginTop: 10 }]}>
          <Text style={styles.uploadLabel}>Portal Background Image (optional)</Text>
          <Text style={styles.uploadHint}>PNG, JPG, or WebP · max 2 MB · 1600×900px landscape recommended. Falls back to Use Platform Default / solid surface if removed.</Text>
          {Platform.OS === 'web' ? (
            // @ts-ignore web-only native file input
            <input
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              disabled={uploading === 'background'}
              onChange={(e: any) => onUpload('background', e.target.files?.[0])}
              style={{ marginTop: 8 }}
            />
          ) : null}
          {value.background_image_key ? (
            <View style={{ marginTop: 8, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                  {bgUrl ? (
                    <Image source={{ uri: bgUrl }} style={{ width: 56, height: 34, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1' }} resizeMode="cover" />
                  ) : null}
                  <Text style={styles.okText}>✓ Custom background active</Text>
                </View>
                {onRemove ? (
                  <Pressable onPress={() => onRemove('background')} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#DC2626' }}>Remove Background Image</Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569' }}>Opacity (readability):</Text>
                {[0.12, 0.25, 0.45, 0.65, 0.85].map((op) => {
                  const active = Math.abs(bgOpacity - op) < 0.06;
                  return (
                    <Pressable
                      key={op}
                      onPress={() => onChange({ ...value, background_opacity: op })}
                      style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: active ? '#0F2747' : '#CBD5E1', backgroundColor: active ? '#0F2747' : '#FFFFFF' }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {Math.round(op * 100)}%
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : (
            <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 6 }}>
              {platformBackgroundKey
                ? 'Using Platform Default background image.'
                : 'No custom background image set — using solid Surface Background colour.'}
            </Text>
          )}
        </View>

        <View style={[styles.uploadBox, { marginTop: 10 }]}>
          <Text style={styles.uploadLabel}>Documents — Agreements / Invoices (PDF Only)</Text>
          <Text style={styles.uploadHint}>Valid PDF only · max 10 MB. Stored privately (never used as logo or favicon).</Text>
          {Platform.OS === 'web' ? (
            // @ts-ignore web-only native file input
            <input
              type="file"
              accept=".pdf,application/pdf"
              disabled={uploading === 'document'}
              onChange={(e: any) => onUpload('document', e.target.files?.[0])}
              style={{ marginTop: 8 }}
            />
          ) : null}
          {documents.length > 0 ? (
            <View style={{ marginTop: 8, gap: 6 }}>
              {documents.map((doc) => (
                <View key={doc.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 5, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747', flex: 1 }} numberOfLines={1}>
                    📄 {doc.title}
                  </Text>
                  {onRemove ? (
                    <Pressable onPress={() => onRemove('document', doc.id)} style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>Remove</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </View>
          ) : docCount > 0 ? (
            <Text style={styles.okText}>✓ {docCount} PDF document(s) uploaded this session</Text>
          ) : null}
        </View>

        <Text style={[styles.sectionTitle, { marginTop: 16 }]}>2. Accent Style Presets & Brand Colours</Text>
        <View style={styles.presetRow}>
          {ACCENT_PRESETS.map((pr) => {
            const active =
              value.primary_color.toLowerCase() === pr.primary.toLowerCase() &&
              value.accent_color.toLowerCase() === pr.accent.toLowerCase();
            return (
              <Pressable
                key={pr.key}
                onPress={() =>
                  onChange({
                    ...value,
                    primary_color: pr.primary,
                    accent_color: pr.accent
                  })
                }
                style={[
                  styles.presetCard,
                  active && { borderColor: pr.swatch, borderWidth: 2, backgroundColor: '#F8FAFC' }
                ]}
              >
                <View style={{ height: 22, width: '100%', borderRadius: 5, backgroundColor: pr.swatch, marginBottom: 6 }} />
                <Text style={{ fontWeight: '800', fontSize: 13, color: '#0F172A' }}>{pr.label}</Text>
                <Text style={{ fontSize: 11, color: '#64748B' }}>{pr.desc}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <ColorPickerRow
            label="Brand Primary Colour"
            value={value.primary_color}
            onChange={(hex) => onChange({ ...value, primary_color: hex })}
          />
          <ColorPickerRow
            label="Accent Colour"
            value={value.accent_color}
            onChange={(hex) => onChange({ ...value, accent_color: hex })}
          />
          <ColorPickerRow
            label="Surface Background"
            value={value.surface_color}
            onChange={(hex) => onChange({ ...value, surface_color: hex })}
          />
          <ColorPickerRow
            label="Text Colour"
            value={value.text_color}
            onChange={(hex) => onChange({ ...value, text_color: hex })}
          />
        </View>

        <Text style={[styles.sectionTitle, { marginTop: 12 }]}>3. Portal Header & Login Layout</Text>
        <View style={{ flexDirection: 'row', gap: 12, marginBottom: 12 }}>
          {(['CARD', 'COMPACT'] as const).map((m) => {
            const active = value.layout_mode === m;
            return (
              <Pressable
                key={m}
                onPress={() => onChange({ ...value, layout_mode: m })}
                style={[
                  styles.layoutCard,
                  {
                    borderColor: active ? value.accent_color : '#CBD5E1',
                    borderWidth: active ? 2 : 1,
                    backgroundColor: active ? `${value.accent_color}12` : '#FFFFFF'
                  }
                ]}
              >
                <View
                  style={{
                    height: m === 'CARD' ? 22 : 12,
                    borderRadius: 4,
                    backgroundColor: value.primary_color,
                    marginBottom: 8
                  }}
                />
                <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                  {m === 'CARD' ? 'Card Layout' : 'Compact Layout'}
                </Text>
                <Text style={{ fontSize: 12, color: '#64748B' }}>
                  {m === 'CARD' ? 'Spacious hero card for welcome & login' : 'Tighter header bar & quick access'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <ToggleRow
          label="Show Logo in Header"
          value={value.show_logo_in_header}
          onChange={(v) => onChange({ ...value, show_logo_in_header: v })}
        />
        <ToggleRow
          label="Show Organization Name in Header"
          value={value.show_name_in_header}
          onChange={(v) => onChange({ ...value, show_name_in_header: v })}
        />

        <View style={{ marginTop: 14 }}>
          <Button label={saveLabel} variant="accent" size="lg" loading={saving} onPress={onSave} />
        </View>
      </View>
      ) : null}

      {/* RIGHT: Identical Live Browser Tab + Portal Welcome/Login Preview */}
      <View style={styles.rightCol}>
        <Text style={styles.sectionTitle}>Live Portal Preview</Text>
        <View style={styles.browserTab}>
          {faviconUrl ? (
            <Image source={{ uri: faviconUrl }} style={{ width: 16, height: 16, borderRadius: 3 }} />
          ) : (
            <View style={{ width: 16, height: 16, borderRadius: 3, backgroundColor: value.accent_color }} />
          )}
          <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>
            {displayName} — Smart QR Attendance
          </Text>
        </View>

        <View style={[styles.previewShell, { backgroundColor: value.surface_color }]}>
          <View
            style={{
              backgroundColor: value.primary_color,
              paddingHorizontal: 18,
              paddingVertical: value.layout_mode === 'CARD' ? 18 : 11,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12
            }}
          >
            {value.show_logo_in_header ? (
              logoUrl ? (
                <Image
                  source={{ uri: logoUrl }}
                  style={{
                    width: value.layout_mode === 'CARD' ? 42 : 30,
                    height: value.layout_mode === 'CARD' ? 42 : 30,
                    borderRadius: 8,
                    backgroundColor: '#FFFFFF'
                  }}
                  resizeMode="contain"
                />
              ) : (
                <View
                  style={{
                    width: value.layout_mode === 'CARD' ? 42 : 30,
                    height: value.layout_mode === 'CARD' ? 42 : 30,
                    borderRadius: 8,
                    backgroundColor: value.accent_color,
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 12 }}>{initials}</Text>
                </View>
              )
            ) : null}
            {value.show_name_in_header ? (
              <Text style={{ color: '#FFFFFF', fontSize: value.layout_mode === 'CARD' ? 18 : 15, fontWeight: '800' }}>
                {displayName}
              </Text>
            ) : null}
          </View>

          <View style={{ padding: 22, alignItems: 'center', position: 'relative', overflow: 'hidden' }}>
            {bgUrl ? (
              <Image
                source={{ uri: bgUrl }}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  width: '100%',
                  height: '100%',
                  opacity: bgOpacity
                }}
                resizeMode="cover"
              />
            ) : null}
            <View style={[styles.previewCard, { position: 'relative', zIndex: 1 }]}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: value.text_color }}>
                Welcome to {greetingName}
              </Text>
              <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2, marginBottom: 12 }}>
                {orgTagline || 'Official Smart QR Attendance Portal'}
              </Text>
              <View style={styles.mockInput}>
                <Text style={{ color: '#94A3B8', fontSize: 12 }}>name@campus.edu</Text>
              </View>
              <View style={styles.mockInput}>
                <Text style={{ color: '#94A3B8', fontSize: 12 }}>••••••••</Text>
              </View>
              <View
                style={{
                  height: 38,
                  borderRadius: 8,
                  backgroundColor: value.accent_color,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginTop: 4
                }}
              >
                <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>Sign In</Text>
              </View>
            </View>
            {portalSlug ? (
              <Text style={{ fontSize: 11, color: '#64748B', marginTop: 10 }}>
                Live URL: /{portalSlug}/portal
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.safetyBox}>
          <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A', marginBottom: 8 }}>
            Fixed Scan Status Colours (Locked for Safety)
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Badge label="VALID (GREEN)" color={FIXED_SCAN_COLORS.valid} />
            <Badge label="LATE (ORANGE)" color={FIXED_SCAN_COLORS.late} />
            <Badge label="BLOCKED (RED)" color={FIXED_SCAN_COLORS.blocked} />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  columns: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' },
  leftCol: { flex: 1.2, minWidth: 240 },
  rightCol: { flex: 1, minWidth: 240 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 10 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  uploadGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  uploadBox: {
    flex: 1,
    flexBasis: 230,
    minWidth: 210,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC'
  },
  uploadLabel: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  uploadHint: { fontSize: 11, color: '#64748B', marginTop: 2 },
  okText: { fontSize: 11, fontWeight: '700', color: '#166534', marginTop: 6 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 },
  presetCard: {
    flex: 1,
    minWidth: 120,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  layoutCard: { flex: 1, borderRadius: 10, padding: 12 },
  browserTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#E2E8F0',
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1'
  },
  previewShell: {
    borderWidth: 1,
    borderTopWidth: 0,
    borderColor: '#CBD5E1',
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    overflow: 'hidden'
  },
  previewCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  mockInput: {
    height: 34,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    marginBottom: 8,
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  safetyBox: {
    marginTop: 14,
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  }
});
