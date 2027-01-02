/**
 * Shared formatting, pluralization, date & billing-cycle helpers.
 * Ensures consistent grammar, numbers, and dates across Admin, Super Admin, and all roles.
 */

export function plural(count: number | null | undefined, singular: string, pluralForm?: string): string {
  const n = Number(count ?? 0);
  const abs = Math.abs(n);
  const word = abs === 1 ? singular : (pluralForm ?? `${singular}s`);
  return `${formatNumber(n)} ${word}`;
}

export function formatNumber(value: number | string | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN');
}

/** Consistent human-readable date: e.g. "27 Dec 2027" */
export function formatDate(value?: string | Date | null): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

/** Standard 12-hour AM/PM time formatting from "HH:MM" or ISO string. */
export function formatTime12h(value?: string | Date | null): string {
  if (!value) return '—';
  const raw = value instanceof Date ? `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}` : String(value).trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})/);
  if (m) {
    const h24 = Number(m[1]);
    const min = Number(m[2]);
    if (h24 >= 0 && h24 <= 23 && min >= 0 && min <= 59) {
      const period = h24 >= 12 ? 'PM' : 'AM';
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      return `${String(h12).padStart(2, '0')}:${String(min).padStart(2, '0')} ${period}`;
    }
  }
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) {
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  }
  return raw;
}

/** Human-readable status badge text (never raw SHOUTING_SNAKE_CASE). */
export function formatStatusLabel(raw?: string | null): string {
  if (!raw) return 'None';
  return raw
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Normalizes billing cycle label and fixes logical mismatches where an annual/1-year
 * subscription window (330+ days) is accidentally tagged "MONTHLY".
 */
export function formatBillingCycle(
  cycle?: string | null,
  startsAt?: string | null,
  expiresAt?: string | null,
  daysRemaining?: number | null
): string {
  const raw = String(cycle ?? '').trim().toUpperCase();
  if (raw === 'YEARLY' || raw === 'ANNUAL' || raw === 'ANNUALLY') return 'Yearly (Annual)';
  if (raw === 'HALF_YEARLY' || raw === 'SEMI_ANNUAL') return 'Half-Yearly';
  if (raw === 'QUARTERLY') return 'Quarterly';
  if (raw === 'MONTHLY') return 'Monthly';
  if (raw === 'CUSTOM') return 'Custom';

  let spanDays: number | null = null;
  if (startsAt && expiresAt) {
    const s = new Date(startsAt).getTime();
    const e = new Date(expiresAt).getTime();
    if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
      spanDays = Math.round((e - s) / 86_400_000);
    }
  }
  const effectiveDays = spanDays ?? (typeof daysRemaining === 'number' ? daysRemaining : null);
  if (effectiveDays !== null && effectiveDays >= 330) return 'Yearly (Annual)';
  if (effectiveDays !== null && effectiveDays >= 170 && effectiveDays <= 200) return 'Half-Yearly';
  if (effectiveDays !== null && effectiveDays >= 80 && effectiveDays <= 100) return 'Quarterly';
  if (effectiveDays !== null && effectiveDays >= 25 && effectiveDays <= 35) return 'Monthly';
  if (!raw) return '—';
  return formatStatusLabel(raw);
}
