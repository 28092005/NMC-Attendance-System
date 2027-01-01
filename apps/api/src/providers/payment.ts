import crypto from 'node:crypto';
import { env } from '../config/env.js';

export type DynamicGatewayProvider = 'RAZORPAY' | 'CASHFREE';

export interface GatewayCredentials {
  provider: DynamicGatewayProvider;
  keyId: string;
  keySecret: string;
  webhookSecret?: string | null;
  mode: 'TEST' | 'LIVE';
  isPlaceholderFallback?: boolean;
}

export interface CheckoutOrderRequest {
  amountPaise: number;
  currency: string;
  receipt: string;
  customer?: {
    id?: string;
    name?: string;
    email?: string;
    phone?: string;
  };
  notes?: Record<string, string>;
}

export interface CheckoutOrderResult {
  provider: string;
  providerOrderId: string;
  paymentSessionId?: string | null;
  amountPaise: number;
  currency: string;
  keyId: string;
  mode: 'test' | 'live';
  isLiveApiOrder: boolean;
}

export interface PaymentProvider {
  readonly name: string;
  createOrder(input: CheckoutOrderRequest): Promise<CheckoutOrderResult>;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
}

export function detectGatewayMode(keyId?: string | null, fallbackMode: 'TEST' | 'LIVE' = 'TEST'): 'TEST' | 'LIVE' {
  const k = String(keyId ?? '').trim();
  if (k.startsWith('rzp_live_') || k.startsWith('CF_LIVE_')) return 'LIVE';
  if (k.startsWith('rzp_test_') || k.startsWith('CF_TEST_')) return 'TEST';
  return fallbackMode;
}

export function hasRealGatewayKeys(creds: Pick<GatewayCredentials, 'provider' | 'keyId' | 'keySecret'>): boolean {
  const id = creds.keyId.trim();
  const sec = creds.keySecret.trim();
  if (!id || !sec) return false;
  if (id === 'rzp_test_placeholder' || sec === 'rzp_test_secret_placeholder') return false;
  if (creds.provider === 'RAZORPAY') {
    return id.startsWith('rzp_test_') || id.startsWith('rzp_live_');
  }
  return id.length >= 6 && sec.length >= 8;
}

export function verifyRazorpayPaymentSignature(orderId: string, paymentId: string, signature: string, keySecret: string): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
  if (!rawBody || !signature || !webhookSecret) return false;
  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyCashfreeWebhookSignature(timestamp: string, rawBody: string, signature: string, webhookSecret: string): boolean {
  if (!rawBody || !signature || !webhookSecret) return false;
  const payload = timestamp ? `${timestamp}${rawBody}` : rawBody;
  const expectedB64 = crypto.createHmac('sha256', webhookSecret).update(payload).digest('base64');
  const a = Buffer.from(expectedB64, 'utf8');
  const b = Buffer.from(signature.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function createDynamicGatewayOrder(
  creds: GatewayCredentials,
  input: CheckoutOrderRequest
): Promise<CheckoutOrderResult> {
  const modeLower = creds.mode === 'LIVE' ? 'live' : 'test';

  // Live API path when real merchant keys are provided
  if (hasRealGatewayKeys(creds) && !creds.isPlaceholderFallback) {
    if (creds.provider === 'RAZORPAY') {
      const auth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          amount: Math.round(input.amountPaise),
          currency: input.currency || 'INR',
          receipt: input.receipt.slice(0, 40),
          notes: input.notes ?? {}
        })
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || !json?.id) {
        throw new Error(json?.error?.description || `Razorpay order creation failed (${res.status})`);
      }
      return {
        provider: 'RAZORPAY',
        providerOrderId: String(json.id),
        amountPaise: Number(json.amount ?? input.amountPaise),
        currency: String(json.currency ?? input.currency ?? 'INR'),
        keyId: creds.keyId,
        mode: modeLower,
        isLiveApiOrder: true
      };
    }

    if (creds.provider === 'CASHFREE') {
      const endpoint =
        creds.mode === 'LIVE'
          ? 'https://api.cashfree.com/pg/orders'
          : 'https://sandbox.cashfree.com/pg/orders';
      const orderId = `cf_${input.receipt.replace(/[^a-zA-Z0-9_-]/g, '')}_${crypto.randomBytes(4).toString('hex')}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-client-id': creds.keyId,
          'x-client-secret': creds.keySecret,
          'x-api-version': '2023-08-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          order_id: orderId,
          order_amount: Number((input.amountPaise / 100).toFixed(2)),
          order_currency: input.currency || 'INR',
          customer_details: {
            customer_id: (input.customer?.id || 'parent_user').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 45),
            customer_name: input.customer?.name || 'Parent',
            customer_email: input.customer?.email || 'parent@example.com',
            customer_phone: (input.customer?.phone || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999'
          }
        })
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || !json?.order_id) {
        throw new Error(json?.message || `Cashfree order creation failed (${res.status})`);
      }
      return {
        provider: 'CASHFREE',
        providerOrderId: String(json.order_id),
        paymentSessionId: json.payment_session_id ?? null,
        amountPaise: input.amountPaise,
        currency: input.currency || 'INR',
        keyId: creds.keyId,
        mode: modeLower,
        isLiveApiOrder: true
      };
    }
  }

  // Fallback sandbox test order (signed server-side using resolved secret)
  const prefix = creds.provider === 'CASHFREE' ? 'cf_test' : 'order_test';
  const providerOrderId = `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
  return {
    provider: creds.provider,
    providerOrderId,
    paymentSessionId: creds.provider === 'CASHFREE' ? `session_${crypto.randomBytes(10).toString('hex')}` : null,
    amountPaise: input.amountPaise,
    currency: input.currency || 'INR',
    keyId: creds.keyId || env.RAZORPAY_KEY_ID,
    mode: 'test',
    isLiveApiOrder: false
  };
}

export async function verifyGatewayCredentialsRemote(creds: {
  provider: DynamicGatewayProvider;
  keyId: string;
  keySecret: string;
  mode?: 'TEST' | 'LIVE';
}): Promise<{ ok: boolean; detectedMode: 'TEST' | 'LIVE'; message: string }> {
  const detectedMode = detectGatewayMode(creds.keyId, creds.mode ?? 'TEST');
  if (!hasRealGatewayKeys(creds)) {
    return {
      ok: false,
      detectedMode,
      message:
        creds.provider === 'RAZORPAY'
          ? 'Enter a valid Razorpay Key ID (starts with rzp_test_ or rzp_live_) and Key Secret.'
          : 'Enter a valid Cashfree App ID and Secret Key.'
    };
  }

  try {
    if (creds.provider === 'RAZORPAY') {
      const auth = Buffer.from(`${creds.keyId.trim()}:${creds.keySecret.trim()}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders?count=1', {
        method: 'GET',
        headers: { Authorization: `Basic ${auth}` }
      });
      if (res.ok) {
        return { ok: true, detectedMode, message: `Razorpay ${detectedMode} credentials verified cleanly!` };
      }
      const errBody: any = await res.json().catch(() => ({}));
      return {
        ok: false,
        detectedMode,
        message: errBody?.error?.description || `Razorpay rejected credentials (HTTP ${res.status}).`
      };
    }

    const baseUrl =
      detectedMode === 'LIVE'
        ? 'https://api.cashfree.com/pg/orders?limit=1'
        : 'https://sandbox.cashfree.com/pg/orders?limit=1';
    const res = await fetch(baseUrl, {
      method: 'GET',
      headers: {
        'x-client-id': creds.keyId.trim(),
        'x-client-secret': creds.keySecret.trim(),
        'x-api-version': '2023-08-01'
      }
    });
    if (res.ok || res.status === 404) {
      return { ok: true, detectedMode, message: `Cashfree ${detectedMode} credentials verified cleanly!` };
    }
    const errBody: any = await res.json().catch(() => ({}));
    return {
      ok: false,
      detectedMode,
      message: errBody?.message || `Cashfree rejected credentials (HTTP ${res.status}).`
    };
  } catch (err: any) {
    return {
      ok: false,
      detectedMode,
      message: `Unable to reach ${creds.provider} API: ${err?.message || 'network timeout'}.`
    };
  }
}

export class RazorpayTestProvider implements PaymentProvider {
  readonly name = 'razorpay_test';

  async createOrder(input: CheckoutOrderRequest): Promise<CheckoutOrderResult> {
    const orderId = `order_test_${crypto.randomBytes(8).toString('hex')}`;
    return {
      provider: this.name,
      providerOrderId: orderId,
      amountPaise: input.amountPaise,
      currency: input.currency,
      keyId: env.RAZORPAY_KEY_ID,
      mode: 'test',
      isLiveApiOrder: false
    };
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    return verifyRazorpayWebhookSignature(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET);
  }
}

export function getPaymentProvider(): PaymentProvider {
  return new RazorpayTestProvider();
}
