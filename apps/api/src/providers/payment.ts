import crypto from 'node:crypto';
import { env } from '../config/env.js';

export interface CheckoutOrderRequest {
  amountPaise: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface CheckoutOrderResult {
  provider: string;
  providerOrderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  mode: 'test' | 'live';
}

export interface PaymentProvider {
  readonly name: string;
  createOrder(input: CheckoutOrderRequest): Promise<CheckoutOrderResult>;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
}

/**
 * Razorpay Test Mode adapter behind the PaymentProvider interface.
 * Replace with real HTTPS call to api.razorpay.com/v1/orders when live test credentials are provided.
 */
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
      mode: 'test'
    };
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    const expected = crypto
      .createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}

export function getPaymentProvider(): PaymentProvider {
  return new RazorpayTestProvider();
}
