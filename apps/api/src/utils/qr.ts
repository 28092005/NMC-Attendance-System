import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { sha256Hex } from './crypto.js';

export interface GeneratedQrCardToken {
  uniqueId: string;
  cardVersion: number;
  rawToken: string;
  tokenHash: string;
  qrPayload: string;
  errorCorrection: 'H' | 'Q';
}

/**
 * Generates a compact, zero-PII signed QR payload:
 *   CS1|v{cardVersion}|{uniqueId}|{randomTokenBase64Url}
 * Never includes name, phone, photo, class, DOB, or any PII.
 * Only the SHA-256 hash (`tokenHash`) is ever persisted in PostgreSQL.
 */
export function generateCardQrToken(params: {
  uniqueId: string;
  cardVersion: number;
  cardKind: 'PERMANENT' | 'TEMP_ONE_DAY';
}): GeneratedQrCardToken {
  const cleanId = params.uniqueId.trim().replace(/\|/g, '');
  const rawToken = crypto.randomBytes(16).toString('base64url'); // 128-bit unguessable token
  const tokenHash = sha256Hex(rawToken);
  const errorCorrection: 'H' | 'Q' = params.cardKind === 'PERMANENT' ? 'H' : 'Q';
  const qrPayload = `CS1|v${params.cardVersion}|${cleanId}|${rawToken}`;
  return {
    uniqueId: cleanId,
    cardVersion: params.cardVersion,
    rawToken,
    tokenHash,
    qrPayload,
    errorCorrection
  };
}

export interface ParsedQrPayload {
  format: 'CS1';
  cardVersion: number;
  uniqueId: string;
  rawToken: string;
  tokenHash: string;
}

/**
 * Parses a scanned QR string and returns its components (or null if invalid/foreign format).
 */
export function parseCardQrPayload(payload: string): ParsedQrPayload | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.trim().split('|');
  if (parts.length !== 4 || parts[0] !== 'CS1') return null;
  const verMatch = /^v(\d+)$/.exec(parts[1]);
  if (!verMatch) return null;
  const cardVersion = Number(verMatch[1]);
  const uniqueId = parts[2];
  const rawToken = parts[3];
  if (!Number.isInteger(cardVersion) || cardVersion < 1 || !uniqueId || rawToken.length < 16) {
    return null;
  }
  return {
    format: 'CS1',
    cardVersion,
    uniqueId,
    rawToken,
    tokenHash: sha256Hex(rawToken)
  };
}

/**
 * Constant-time token hash verification (prevents timing side-channel leaks).
 */
export function verifyTokenHash(storedHashHex: string, candidateHashHex: string): boolean {
  const a = Buffer.from(storedHashHex, 'hex');
  const b = Buffer.from(candidateHashHex, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Renders a crisp BLACK-ON-WHITE QR SVG (strictly enforcing Level H/Q and >= 4-module quiet zone).
 * Theme colours NEVER override the QR foreground/background!
 */
export async function renderQrSvg(
  payload: string,
  errorCorrection: 'H' | 'Q',
  quietZoneModules = 4
): Promise<string> {
  const safeMargin = Math.max(4, quietZoneModules);
  return QRCode.toString(payload, {
    type: 'svg',
    errorCorrectionLevel: errorCorrection,
    margin: safeMargin,
    color: {
      dark: '#000000',
      light: '#FFFFFF'
    }
  });
}

/**
 * Renders a crisp BLACK-ON-WHITE QR PNG Data URL (for mobile/web previews and print sheets).
 */
export async function renderQrDataUrl(
  payload: string,
  errorCorrection: 'H' | 'Q',
  quietZoneModules = 4,
  widthPx = 320
): Promise<string> {
  const safeMargin = Math.max(4, quietZoneModules);
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: errorCorrection,
    margin: safeMargin,
    width: Math.max(180, widthPx),
    color: {
      dark: '#000000',
      light: '#FFFFFF'
    }
  });
}
