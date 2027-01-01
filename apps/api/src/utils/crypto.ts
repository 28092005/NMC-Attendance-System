import crypto from 'node:crypto';
import argon2 from 'argon2';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { env } from '../config/env.js';

const accessSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

export interface AccessTokenClaims extends JWTPayload {
  sub: string;
  actorType: 'SUPER_ADMIN' | 'USER';
  tenantId: string | null;
  isTenantAdmin: boolean;
  isSuperAdmin: boolean;
  platform: 'MOBILE' | 'WEB';
  name: string;
}

export async function hashSecret(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

export async function verifySecret(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export async function signAccessToken(
  claims: Omit<AccessTokenClaims, 'iat' | 'exp'>,
  ttlMinutes = env.ACCESS_TOKEN_TTL_MINUTES
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${ttlMinutes}m`)
    .sign(accessSecret);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, accessSecret);
  return payload as AccessTokenClaims;
}

const tempQrKey = crypto.createHash('sha256').update(env.QR_TOKEN_PEPPER).digest();

/**
 * Encrypts a short-lived TEMP_ONE_DAY QR payload using AES-256-GCM so authorized
 * same-tenant Admins can view & print the exact matching scannable QR without plaintext DB storage.
 */
export function encryptTempQrPayload(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tempQrKey, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptTempQrPayload(blob?: string | null): string | null {
  if (!blob) return null;
  try {
    const [ivB64, tagB64, encB64] = blob.split('.');
    if (!ivB64 || !tagB64 || !encB64) return null;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const enc = Buffer.from(encB64, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', tempQrKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export const encryptSecretAes256Gcm = encryptTempQrPayload;
export const decryptSecretAes256Gcm = decryptTempQrPayload;
