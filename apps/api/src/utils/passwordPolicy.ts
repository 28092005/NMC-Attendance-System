import crypto from 'node:crypto';
import { evaluatePasswordStrength } from '@campus/shared';

export function validatePasswordStrength(
  password: string,
  opts?: { currentPassword?: string; minLength?: number }
): { ok: boolean; message?: string } {
  const res = evaluatePasswordStrength(password, opts);
  return { ok: res.ok, message: res.message };
}

export function generateTemporaryPassword(length = 12): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return `Tmp@${out.slice(0, Math.max(8, length - 4))}${bytes[0] % 10}a`;
}

export function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 999999));
}

export function tempPasswordExpiryDate(hours = 72): Date {
  return new Date(Date.now() + hours * 3600_000);
}
