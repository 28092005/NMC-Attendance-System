import { env } from '../config/env.js';

export interface CaptchaVerificationResult {
  ok: boolean;
  message?: string;
}

export interface CaptchaProvider {
  verify(token?: string | null, ip?: string): Promise<CaptchaVerificationResult>;
}

/**
 * Turnstile / reCAPTCHA-ready provider behind an interface.
 * In development (when no secret key is configured), allows submissions through while enforcing honeypot + rate limiting.
 */
class DefaultCaptchaProvider implements CaptchaProvider {
  async verify(token?: string | null): Promise<CaptchaVerificationResult> {
    const secret = process.env.CAPTCHA_SECRET_KEY;
    if (!secret) {
      if (env.NODE_ENV === 'production') {
        return { ok: false, message: 'CAPTCHA verification is not configured on this server.' };
      }
      return { ok: true };
    }
    if (!token || token.trim().length < 5) {
      return { ok: false, message: 'Please complete the CAPTCHA verification.' };
    }
    // Plug real Cloudflare Turnstile / Google reCAPTCHA siteverify HTTPS call here when secret is set
    return { ok: true };
  }
}

export const captchaProvider: CaptchaProvider = new DefaultCaptchaProvider();
