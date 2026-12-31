import { describe, expect, it } from 'vitest';
import { validatePasswordStrength, generateTemporaryPassword } from '../src/utils/passwordPolicy.js';
import { validateUploadByMagicBytes } from '../src/utils/uploads.js';

describe('Upload magic-byte & SVG XSS validation', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const pdfHeader = Buffer.from('%PDF-1.7 sample');

  it('accepts valid PNG for logo and favicon', () => {
    expect(validateUploadByMagicBytes('logo', pngHeader).mimeType).toBe('image/png');
    expect(validateUploadByMagicBytes('favicon', pngHeader).mimeType).toBe('image/png');
  });

  it('rejects PDF masquerading as logo or favicon', () => {
    expect(() => validateUploadByMagicBytes('logo', pdfHeader)).toThrow(/PDF is not allowed/i);
    expect(() => validateUploadByMagicBytes('favicon', pdfHeader)).toThrow(/PDF is not allowed/i);
  });

  it('accepts real PDF only for documents', () => {
    expect(validateUploadByMagicBytes('document', pdfHeader).mimeType).toBe('application/pdf');
    expect(() => validateUploadByMagicBytes('document', pngHeader)).toThrow(/PDF/i);
  });

  it('rejects oversize favicon (> 256 KB)', () => {
    const big = Buffer.concat([pngHeader, Buffer.alloc(300 * 1024)]);
    expect(() => validateUploadByMagicBytes('favicon', big)).toThrow(/256 KB/i);
  });

  it('sanitizes dangerous script and onclick handlers inside SVG logos', () => {
    const evilSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>');
    const clean = validateUploadByMagicBytes('logo', evilSvg).buffer.toString('utf8');
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onload=/i);
    expect(clean).toMatch(/<rect/i);
  });
});

describe('Password policy & temporary credential generator', () => {
  it('rejects weak and commonly breached passwords', () => {
    expect(validatePasswordStrength('short1').ok).toBe(false);
    expect(validatePasswordStrength('password123').ok).toBe(false);
    expect(validatePasswordStrength('OnlyLettersHere').ok).toBe(false);
  });

  it('accepts strong password and generates valid temp passwords', () => {
    expect(validatePasswordStrength('Sourav@27').ok).toBe(true);
    const tmp = generateTemporaryPassword(12);
    expect(validatePasswordStrength(tmp).ok).toBe(true);
  });
});
