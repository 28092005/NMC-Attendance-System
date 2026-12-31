import { Platform } from 'react-native';

export type OfflineScanMode = 'GATE_ENTRY' | 'GATE_EXIT' | 'MESS' | 'CANTEEN' | 'BUS';

export interface OfflinePackCard {
  id: string;
  unique_id: string;
  card_kind: 'PERMANENT' | 'TEMP_ONE_DAY';
  card_version: number;
  token_hash: string;
  status: string;
  expires_at: string | null;
  max_scans: number | null;
  pass_category: string | null;
  return_required: boolean;
  visitor_name: string | null;
  guests_allowed: number;
  person_name: string | null;
  person_type: string | null;
  class_name: string | null;
  section: string | null;
}

export interface OfflinePack {
  institutionId: string;
  syncedAt: string;
  settingsVersion: number;
  school_timings: Record<string, any>;
  attendance_rules: Record<string, any>;
  security_rules: Record<string, any>;
  holidays: Array<{ holiday_date: string; name: string; holiday_type: string; disable_scanning: boolean }>;
  cards: OfflinePackCard[];
}

export interface QueuedOfflineScan {
  client_event_id: string;
  qr_payload: string;
  scan_mode: OfflineScanMode;
  gate_name: string;
  device_scanned_at: string;
  override_reason?: string | null;
  local_preview?: {
    allowed: boolean;
    label: string;
    color: string;
    message: string;
  };
}

const packKey = (instId: string) => `campus_offline_pack_${instId}`;
const queueKey = (instId: string) => `campus_offline_queue_${instId}`;

export function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function loadOfflinePack(instId: string): OfflinePack | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(packKey(instId));
    return raw ? (JSON.parse(raw) as OfflinePack) : null;
  } catch {
    return null;
  }
}

export function saveOfflinePack(pack: OfflinePack): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
  window.localStorage.setItem(packKey(pack.institutionId), JSON.stringify(pack));
}

export function loadOfflineQueue(instId: string): QueuedOfflineScan[] {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(queueKey(instId));
    return raw ? (JSON.parse(raw) as QueuedOfflineScan[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(instId: string, queue: QueuedOfflineScan[]): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) return;
  window.localStorage.setItem(queueKey(instId), JSON.stringify(queue));
}

async function sha256HexBrowser(input: string): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyQrAgainstOfflinePack(
  pack: OfflinePack | null,
  qrPayload: string,
  scanMode: OfflineScanMode
): Promise<{
  allowed: boolean;
  color: string;
  label: string;
  message: string;
  personName?: string | null;
  uniqueId?: string | null;
}> {
  const parts = qrPayload.trim().split('|');
  if (parts.length !== 4 || parts[0] !== 'CS1') {
    return { allowed: false, color: '#DC2626', label: 'INVALID QR', message: 'Unrecognized QR format (expected CS1 payload).' };
  }
  const verMatch = /^v(\d+)$/.exec(parts[1]);
  if (!verMatch) {
    return { allowed: false, color: '#DC2626', label: 'INVALID QR', message: 'Invalid QR version segment.' };
  }
  const uniqueId = parts[2];
  const cardVersion = Number(verMatch[1]);
  const rawToken = parts[3];

  if (!pack) {
    return {
      allowed: true,
      color: '#D97706',
      label: 'QUEUED (NO PACK)',
      message: 'No offline pack downloaded yet — queued to verify when back online.',
      uniqueId
    };
  }

  const hashHex = await sha256HexBrowser(rawToken);
  if (!hashHex) {
    return {
      allowed: true,
      color: '#D97706',
      label: 'QUEUED OFFLINE',
      message: 'Saved offline — will verify signature on server sync.',
      uniqueId
    };
  }

  const match = pack.cards.find((c) => c.token_hash === hashHex);
  if (!match) {
    return {
      allowed: false,
      color: '#DC2626',
      label: 'BLOCKED (OFFLINE)',
      message: 'Card not found in cached active cards (fake, old, or foreign organization).',
      uniqueId
    };
  }
  if (match.unique_id !== uniqueId || Number(match.card_version) !== cardVersion) {
    return {
      allowed: false,
      color: '#DC2626',
      label: 'BLOCKED (VERSION)',
      message: 'Old card version detected offline — ask for the latest card.',
      uniqueId
    };
  }
  if (match.expires_at && new Date(match.expires_at).getTime() < Date.now()) {
    return {
      allowed: false,
      color: '#DC2626',
      label: 'EXPIRED (OFFLINE)',
      message: `Pass ${match.unique_id} expired at ${new Date(match.expires_at).toLocaleString()}.`,
      personName: match.person_name || match.visitor_name,
      uniqueId
    };
  }

  return {
    allowed: true,
    color: '#16A34A',
    label: `VERIFIED OFFLINE (${scanMode})`,
    message: `Matched cached SHA-256 signature. Queued for server sync.`,
    personName: match.person_name || match.visitor_name,
    uniqueId: match.unique_id
  };
}
