import React, { useEffect, useState } from 'react';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { BrandingPreviewEditor, type BrandingState } from '@/components/BrandingPreviewEditor';
import { Banner, Card, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

const INITIAL_BRANDING: BrandingState = {
  primary_color: '#0F2747',
  accent_color: '#0D9488',
  surface_color: '#F8FAFC',
  text_color: '#0F172A',
  layout_mode: 'CARD',
  show_logo_in_header: true,
  show_name_in_header: true,
  logo_object_key: null,
  favicon_object_key: null
};

export default function BrandingScreen() {
  const { tenant, activeInstitution, refreshInstitutions, accessToken, user, hasPermission } = useAuth();
  const { applyBranding } = useTheme();
  const canEditBranding = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin || hasPermission('branding.update'));

  const [branding, setBranding] = useState<BrandingState>(INITIAL_BRANDING);
  const [platformBgKey, setPlatformBgKey] = useState<string | null>(null);
  const [docs, setDocs] = useState<any[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const loadDocs = async () => {
    try {
      const r = await apiRequest<{ items: any[] }>('/api/v1/documents');
      setDocs(r.items ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!activeInstitution) return;
    void loadDocs();
    apiRequest<{ platform_background_key: string | null }>('/api/v1/public/platform-background', { skipAuth: true })
      .then((r) => setPlatformBgKey(r.platform_background_key ?? null))
      .catch(() => undefined);
    apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/branding`)
      .then((b) => {
        setBranding({
          primary_color: b.primary_color || '#0F2747',
          accent_color: b.accent_color || '#0D9488',
          surface_color: b.surface_color || '#F8FAFC',
          text_color: b.text_color || '#0F172A',
          layout_mode: b.layout_mode === 'COMPACT' ? 'COMPACT' : 'CARD',
          show_logo_in_header: b.show_logo_in_header !== false,
          show_name_in_header: b.show_name_in_header !== false,
          logo_object_key: b.logo_object_key ?? null,
          favicon_object_key: b.favicon_object_key ?? null,
          background_image_key: b.background_image_key ?? null,
          background_opacity: b.background_opacity !== undefined ? Number(b.background_opacity) : 0.22
        });
      })
      .catch(() => undefined);
  }, [activeInstitution?.id]);

  const handleFileUpload = async (kind: 'logo' | 'favicon' | 'background' | 'document', file: any) => {
    if (!activeInstitution || !file) return;
    setErr(null);
    setUploading(kind);
    try {
      const form = new FormData();
      form.append('file', file);
      const endpoint =
        kind === 'logo'
          ? `/api/v1/institutions/${activeInstitution.id}/branding/logo`
          : kind === 'favicon'
            ? `/api/v1/institutions/${activeInstitution.id}/branding/favicon`
            : kind === 'background'
              ? `/api/v1/institutions/${activeInstitution.id}/branding/background`
              : `/api/v1/documents`;

      const res = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        body: form
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message ?? 'Upload failed');

      if (kind === 'logo') {
        setBranding((cur) => ({ ...cur, logo_object_key: json.logo_object_key }));
        await refreshInstitutions();
        setToast('Logo uploaded & applied across your sidebar, dashboard & portal!');
      } else if (kind === 'favicon') {
        setBranding((cur) => ({ ...cur, favicon_object_key: json.favicon_object_key }));
        await refreshInstitutions();
        setToast('Favicon uploaded & applied to your browser tab!');
      } else if (kind === 'background') {
        setBranding((cur) => ({ ...cur, background_image_key: json.background_image_key }));
        await refreshInstitutions();
        setToast('Background image uploaded & live in preview!');
      } else {
        await loadDocs();
        setToast(`PDF document "${json.title}" stored securely!`);
      }
    } catch (e: any) {
      setErr(e.message ?? 'Upload failed');
    } finally {
      setUploading(null);
    }
  };

  const handleRemoveAsset = async (kind: 'logo' | 'favicon' | 'background' | 'document', docId?: string) => {
    if (!activeInstitution) return;
    setErr(null);
    try {
      if (kind === 'logo') {
        await apiRequest(`/api/v1/institutions/${activeInstitution.id}/branding/logo`, { method: 'DELETE' });
        setBranding((cur) => ({ ...cur, logo_object_key: null }));
        await refreshInstitutions();
        setToast('Organization logo removed.');
      } else if (kind === 'favicon') {
        await apiRequest(`/api/v1/institutions/${activeInstitution.id}/branding/favicon`, { method: 'DELETE' });
        setBranding((cur) => ({ ...cur, favicon_object_key: null }));
        await refreshInstitutions();
        setToast('Browser favicon removed.');
      } else if (kind === 'background') {
        await apiRequest(`/api/v1/institutions/${activeInstitution.id}/branding/background`, { method: 'DELETE' });
        setBranding((cur) => ({ ...cur, background_image_key: null }));
        await refreshInstitutions();
        setToast('Background image removed — falling back to Use Platform Default / solid surface.');
      } else if (docId) {
        await apiRequest(`/api/v1/documents/${docId}`, { method: 'DELETE' });
        setDocs((cur) => cur.filter((d) => d.id !== docId));
        setToast('PDF document removed.');
      }
    } catch (e: any) {
      setErr(e.message ?? 'Could not remove item');
    }
  };

  const save = async () => {
    if (!activeInstitution) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/branding`, {
        method: 'PUT',
        body: JSON.stringify({
          primary_color: branding.primary_color,
          accent_color: branding.accent_color,
          surface_color: branding.surface_color,
          text_color: branding.text_color,
          layout_mode: branding.layout_mode,
          show_logo_in_header: branding.show_logo_in_header,
          show_name_in_header: branding.show_name_in_header,
          background_opacity: branding.background_opacity ?? 0.22
        })
      });
      applyBranding({
        primary_color: branding.primary_color,
        accent_color: branding.accent_color,
        surface_color: branding.surface_color,
        text_color: branding.text_color
      });
      await refreshInstitutions();
      setToast(`Branding saved for ${activeInstitution.name}`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell
      title="Branding & Live Preview"
      subtitle="Upload logo, favicon, choose colours & layout — preview exactly how your portal & login page look"
    >
      {err ? <Banner message={err} tone="error" /> : null}
      <Card>
        <BrandingPreviewEditor
          orgName={activeInstitution?.name ?? tenant?.display_name ?? 'Your Campus'}
          orgShortName={tenant?.short_name}
          orgTagline={tenant?.tagline}
          portalSlug={tenant?.slug}
          value={branding}
          platformBackgroundKey={platformBgKey}
          onChange={canEditBranding ? setBranding : (() => {})}
          onUpload={handleFileUpload}
          onRemove={canEditBranding ? handleRemoveAsset : undefined}
          documents={docs}
          uploading={uploading}
          docCount={docs.length}
          onSave={save}
          saving={saving}
          readOnly={!canEditBranding}
          saveLabel="Save & Apply Branding"
        />
      </Card>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
