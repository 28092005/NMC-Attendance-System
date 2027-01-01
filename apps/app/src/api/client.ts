import { Platform } from 'react-native';

export const API_BASE_URL =
  (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_API_URL) || 'http://localhost:4000';

export const WS_BASE_URL =
  (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_WS_URL) || 'ws://localhost:4000/api/v1/ws';

const isMobileBrowser =
  Platform.OS === 'web' &&
  typeof navigator !== 'undefined' &&
  /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');

export const CLIENT_PLATFORM: 'WEB' | 'MOBILE' =
  Platform.OS === 'web' ? (isMobileBrowser ? 'MOBILE' : 'WEB') : 'MOBILE';

let accessTokenRef: string | null = null;
let refreshTokenRef: string | null = null;
let onTokensUpdated: ((a: string, r: string) => void) | null = null;
let onTenantBlocked: ((code: string, message: string) => void) | null = null;

export function setAuthTokens(access: string | null, refresh: string | null) {
  accessTokenRef = access;
  refreshTokenRef = refresh;
}

export function registerTokenUpdater(cb: (a: string, r: string) => void) {
  onTokensUpdated = cb;
}

export function registerTenantBlockedHandler(cb: (code: string, message: string) => void) {
  onTenantBlocked = cb;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly data?: any
  ) {
    super(message);
  }
}

async function tryRefresh(): Promise<boolean> {
  if (!refreshTokenRef) return false;
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: refreshTokenRef })
    });
    if (!res.ok) return false;
    const data = await res.json();
    accessTokenRef = data.accessToken;
    refreshTokenRef = data.refreshToken;
    onTokensUpdated?.(data.accessToken, data.refreshToken);
    return true;
  } catch {
    return false;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; _retried?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>)
  };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (!options.skipAuth && accessTokenRef) {
    headers.Authorization = `Bearer ${accessTokenRef}`;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  if (res.status === 401 && !options.skipAuth && !options._retried && (await tryRefresh())) {
    return apiRequest<T>(path, { ...options, _retried: true });
  }

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    if (res.status === 403 && (json?.error === 'TENANT_ON_HOLD' || json?.error === 'TENANT_SUSPENDED')) {
      onTenantBlocked?.(json.error, json?.message ?? 'Workspace access disabled.');
    }
    throw new ApiError(
      res.status,
      json?.error ?? 'REQUEST_FAILED',
      json?.message ?? `Request failed (${res.status})`,
      json
    );
  }
  return json as T;
}
