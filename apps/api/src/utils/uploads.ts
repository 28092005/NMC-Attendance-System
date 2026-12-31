/**
 * Hardened file-upload validator checking real magic bytes (never trusting extensions or MIME headers alone),
 * size limits, and stripping dangerous SVG scripts/handlers.
 */

export type AllowedUploadKind = 'logo' | 'favicon' | 'document';

export interface ValidatedUpload {
  mimeType: string;
  extension: string;
  buffer: Buffer;
}

const MAX_SIZES: Record<AllowedUploadKind, number> = {
  logo: 2 * 1024 * 1024, // 2 MB
  favicon: 256 * 1024, // 256 KB
  document: 10 * 1024 * 1024 // 10 MB PDF
};

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isWebp(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isIco(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00;
}

function isPdf(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function isSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/**
 * Strips script tags, foreignObject, inline event handlers, and javascript: URIs from SVG uploads.
 */
function sanitizeSvg(raw: string): Buffer {
  let clean = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, '');
  if (!/<svg[\s>]/i.test(clean)) {
    throw Object.assign(new Error('Invalid SVG document'), { statusCode: 400 });
  }
  return Buffer.from(clean, 'utf8');
}

export function validateUploadByMagicBytes(kind: AllowedUploadKind, buffer: Buffer): ValidatedUpload {
  const maxBytes = MAX_SIZES[kind];
  if (buffer.length === 0) {
    throw Object.assign(new Error('Uploaded file is empty'), { statusCode: 400 });
  }
  if (buffer.length > maxBytes) {
    const label = kind === 'favicon' ? '256 KB' : kind === 'logo' ? '2 MB' : '10 MB';
    throw Object.assign(new Error(`File exceeds maximum allowed size (${label})`), { statusCode: 413 });
  }

  if (kind === 'document') {
    if (!isPdf(buffer)) {
      throw Object.assign(new Error('Only valid PDF documents are accepted for document uploads'), { statusCode: 400 });
    }
    return { mimeType: 'application/pdf', extension: '.pdf', buffer };
  }

  if (kind === 'favicon') {
    if (isPng(buffer)) return { mimeType: 'image/png', extension: '.png', buffer };
    if (isIco(buffer)) return { mimeType: 'image/x-icon', extension: '.ico', buffer };
    throw Object.assign(new Error('Favicon must be a valid PNG or ICO file (max 256 KB). PDF is not allowed.'), {
      statusCode: 400
    });
  }

  // logo: PNG, JPG, WebP, or sanitized SVG
  if (isPng(buffer)) return { mimeType: 'image/png', extension: '.png', buffer };
  if (isJpeg(buffer)) return { mimeType: 'image/jpeg', extension: '.jpg', buffer };
  if (isWebp(buffer)) return { mimeType: 'image/webp', extension: '.webp', buffer };
  if (isSvg(buffer)) {
    return { mimeType: 'image/svg+xml', extension: '.svg', buffer: sanitizeSvg(buffer.toString('utf8')) };
  }
  throw Object.assign(
    new Error('Logo must be a valid PNG, JPG, WebP, or SVG image (max 2 MB). PDF is not allowed.'),
    { statusCode: 400 }
  );
}
