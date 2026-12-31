import { describe, expect, it } from 'vitest';
import {
  applyFieldRule,
  calculateA4Layout,
  cardTemplateUpdateSchema,
  deriveSrnPatternFromExample,
  extractPrefixAndDigits,
  getEffectiveFieldRule,
  normalizeAndValidateSrn,
  normalizePersonTextFields,
  resolveCardDimensions
} from '@campus/shared';
import { generateCardQrToken, parseCardQrPayload, renderQrDataUrl, verifyTokenHash } from '../src/utils/qr.js';

describe('Module 2: Signed Zero-PII QR, Error Correction & A4 Layout', () => {
  it('generates zero-PII permanent QR payload with Level H and SHA-256 hash only', () => {
    const qr = generateCardQrToken({
      uniqueId: 'SRN2026001',
      cardVersion: 1,
      cardKind: 'PERMANENT'
    });
    expect(qr.errorCorrection).toBe('H');
    expect(qr.qrPayload).toMatch(/^CS1\|v1\|SRN2026001\|[A-Za-z0-9_-]{20,}$/);
    expect(qr.qrPayload).not.toContain(qr.tokenHash);
    expect(qr.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('generates temporary one-day QR payload with Level Q (never L or M)', () => {
    const qr = generateCardQrToken({
      uniqueId: 'TMP-AB12',
      cardVersion: 1,
      cardKind: 'TEMP_ONE_DAY'
    });
    expect(qr.errorCorrection).toBe('Q');
    const parsed = parseCardQrPayload(qr.qrPayload);
    expect(parsed).not.toBeNull();
    expect(parsed?.uniqueId).toBe('TMP-AB12');
    expect(verifyTokenHash(qr.tokenHash, parsed!.tokenHash)).toBe(true);
  });

  it('rejects tampered tokens and foreign QR payloads', () => {
    const qr = generateCardQrToken({ uniqueId: 'SRN1', cardVersion: 1, cardKind: 'PERMANENT' });
    expect(parseCardQrPayload('https://evil.example.com?name=Student')).toBeNull();
    expect(parseCardQrPayload('CS1|v0|SRN1|short')).toBeNull();

    const forged = generateCardQrToken({ uniqueId: 'SRN1', cardVersion: 1, cardKind: 'PERMANENT' });
    const parsedForged = parseCardQrPayload(forged.qrPayload)!;
    expect(verifyTokenHash(qr.tokenHash, parsedForged.tokenHash)).toBe(false);
  });

  it('renders crisp black-on-white QR PNG data URL with Level H & >=4 module quiet zone', async () => {
    const qr = generateCardQrToken({ uniqueId: 'SRN2026999', cardVersion: 2, cardKind: 'PERMANENT' });
    const url = await renderQrDataUrl(qr.qrPayload, 'H', 4, 240);
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('rejects QR size below 25mm or quiet zone below 4 modules', () => {
    const badSize = cardTemplateUpdateSchema.safeParse({
      show_fields: ['qr'],
      qr_size_mm: 18
    });
    expect(badSize.success).toBe(false);

    const badZone = cardTemplateUpdateSchema.safeParse({
      show_fields: ['qr'],
      qr_size_mm: 25,
      quiet_zone_modules: 2
    });
    expect(badZone.success).toBe(false);
  });

  it('calculates exact A4 sheets for 500 horizontal and vertical CR80 cards', () => {
    const h = resolveCardDimensions('CR80', 'HORIZONTAL');
    const hLayout = calculateA4Layout(500, h.widthMm, h.heightMm, false);
    expect(hLayout.perSheet).toBe(8);
    expect(hLayout.frontSheets).toBe(63);
    expect(hLayout.totalSheets).toBe(63);

    const hBoth = calculateA4Layout(500, h.widthMm, h.heightMm, true);
    expect(hBoth.totalSheets).toBe(126);

    const v = resolveCardDimensions('CR80', 'VERTICAL');
    const vLayout = calculateA4Layout(500, v.widthMm, v.heightMm, false);
    expect(vLayout.perSheet).toBe(9);
    expect(vLayout.frontSheets).toBe(56);
  });

  it('derives SRN pattern mask and normalizes messy mixed-case/spaced SRNs & short rolls', () => {
    expect(deriveSrnPatternFromExample('02FE23BCS127')).toBe('##AA##AAA###');
    expect(extractPrefixAndDigits('02FE23BCS127')).toEqual({ prefix: '02FE23BCS', digits: 3 });

    const rule = {
      srn_format: {
        enabled: true,
        example: '02FE23BCS127',
        pattern: '##AA##AAA###',
        space_mode: 'REMOVE' as const,
        auto_prefix_enabled: true,
        prefix: '02FE23BCS',
        pad_digits: 3
      },
      normalization: {
        id_case: 'UPPER' as const,
        name_case: 'TITLE' as const,
        class_case: 'UPPER' as const,
        custom_case: 'TITLE' as const,
        trim_and_collapse_spaces: true,
        strip_phone_symbols: true
      }
    };

    const spaced = normalizeAndValidateSrn('02fe23bcs 127', rule);
    expect(spaced.valid).toBe(true);
    expect(spaced.value).toBe('02FE23BCS127');

    const shortRoll = normalizeAndValidateSrn('70', rule);
    expect(shortRoll.valid).toBe(true);
    expect(shortRoll.value).toBe('02FE23BCS070');

    const bad = normalizeAndValidateSrn('XYZ-99', rule);
    expect(bad.valid).toBe(false);
    expect(bad.reason).toContain('02FE23BCS127');

    const norm = normalizePersonTextFields(
      {
        full_name: '  aARAv   shARMA ',
        class_name: 'cse',
        section: 'b',
        blood_group: 'o +ve',
        phone: '+91 98765-43210',
        photo_url: 'https://Example.COM/AbC.jpg'
      },
      rule
    );
    expect(norm.full_name).toBe('Aarav Sharma');
    expect(norm.class_name).toBe('CSE');
    expect(norm.section).toBe('B');
    expect(norm.blood_group).toBe('O+');
    expect(norm.phone).toBe('+919876543210');
    expect(norm.photo_url).toBe('https://Example.COM/AbC.jpg');
  });

  it('applies per-column field_rules uniformly to ANY column including custom fields', () => {
    const cfg = {
      field_rules: {
        unique_id: {
          text_case: 'UPPER' as const,
          space_mode: 'REMOVE' as const,
          pattern_enabled: true,
          example: '02FE23BCS127',
          pattern: '##AA##AAA###',
          auto_prefix_enabled: true,
          prefix: '02FE23BCS',
          pad_digits: 3
        },
        bus_route: {
          text_case: 'UPPER' as const,
          space_mode: 'REMOVE' as const,
          pattern_enabled: true,
          example: 'ROUTE-04',
          pattern: 'AAAAA-##',
          auto_prefix_enabled: true,
          prefix: 'ROUTE-',
          pad_digits: 2
        },
        full_name: {
          text_case: 'TITLE' as const,
          space_mode: 'COLLAPSE' as const
        }
      }
    };

    expect(applyFieldRule('unique_id', '02fe23bcs 127', cfg).value).toBe('02FE23BCS127');
    expect(applyFieldRule('unique_id', '70', cfg).value).toBe('02FE23BCS070');
    expect(applyFieldRule('bus_route', '4', cfg, 'Bus Route').value).toBe('ROUTE-04');
    expect(applyFieldRule('bus_route', 'route-12', cfg, 'Bus Route').valid).toBe(true);
    expect(applyFieldRule('bus_route', 'WRONG', cfg, 'Bus Route').valid).toBe(false);
    expect(applyFieldRule('full_name', '  rAvI   kUmAr ', cfg).value).toBe('Ravi Kumar');
    expect(getEffectiveFieldRule('photo_url', cfg).text_case).toBe('AS_TYPED');
  });
});
