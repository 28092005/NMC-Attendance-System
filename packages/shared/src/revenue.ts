export type NormalizedBillingCycle = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'UNKNOWN';

export interface BillingCycleOptions {
  validityDays?: number | string | null;
  startsAt?: string | Date | null;
  expiresAt?: string | Date | null;
}

export interface RevenueRecord {
  tenantStatus?: string | null;
  subscriptionStatus?: string | null;
  billingCycle?: string | null;
  pricePaise?: number | string | null;
  validityDays?: number | string | null;
  startsAt?: string | Date | null;
  expiresAt?: string | Date | null;
}

export interface RevenueMetrics {
  activeCount: number;
  overdueCount: number;
  trialCount: number;
  estMonthlyRevPaise: number;
  estAnnualRevPaise: number;
  trialPipelineMonthlyRevPaise: number;
  /** Rounded INR helpers for display */
  estMonthlyRevInr: number;
  estAnnualRevInr: number;
  trialPipelineMonthlyRevInr: number;
  /** Exact decimal INR helpers for tests/tooltips */
  estMonthlyRevExactInr: number;
}

function safeNonNegativeNumber(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function computeSpanDays(startsAt?: string | Date | null, expiresAt?: string | Date | null): number | null {
  if (!startsAt || !expiresAt) return null;
  const s = startsAt instanceof Date ? startsAt.getTime() : new Date(startsAt).getTime();
  const e = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return null;
  return Math.round((e - s) / 86_400_000);
}

/**
 * Normalizes billing cycle strings case-insensitively and corrects mismatched rows
 * where an annual/multi-month plan (e.g. validity_days >= 330) is tagged "MONTHLY".
 */
export function normalizeBillingCycle(
  rawCycle?: string | null,
  opts?: BillingCycleOptions
): NormalizedBillingCycle {
  const cleaned = String(rawCycle ?? '')
    .trim()
    .toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');

  let cycle: NormalizedBillingCycle = 'UNKNOWN';
  if (cleaned.includes('half') || cleaned.includes('semi')) {
    cycle = 'HALF_YEARLY';
  } else if (cleaned.includes('year') || cleaned.includes('annual')) {
    cycle = 'YEARLY';
  } else if (cleaned.includes('quarter') || cleaned === 'qtr') {
    cycle = 'QUARTERLY';
  } else if (cleaned.includes('month') || cleaned === 'mo') {
    cycle = 'MONTHLY';
  }

  const validityDays = safeNonNegativeNumber(opts?.validityDays);
  const spanDays = computeSpanDays(opts?.startsAt, opts?.expiresAt);
  // If explicit plan validityDays is provided, trust it (30d stays MONTHLY even on a 365d manual row).
  // Only fall back to spanDays when validityDays is absent/0 (legacy rows without plan validity).
  const effectiveDays = validityDays > 0 ? validityDays : spanDays ?? 0;
  if (effectiveDays >= 330 && (cycle === 'UNKNOWN' || cycle === 'MONTHLY')) {
    return 'YEARLY';
  }
  if (cycle === 'UNKNOWN') {
    if (effectiveDays >= 170 && effectiveDays <= 200) return 'HALF_YEARLY';
    if (effectiveDays >= 80 && effectiveDays <= 100) return 'QUARTERLY';
    if (effectiveDays >= 25 && effectiveDays <= 35) return 'MONTHLY';
  }

  return cycle;
}

/**
 * Converts a subscription price (in paise) to its normalized monthly equivalent (in paise).
 * Safely falls back to 0 for null, undefined, negative, or non-numeric prices.
 */
export function toMonthlyPaise(
  pricePaise: number | string | null | undefined,
  rawCycle?: string | null,
  opts?: BillingCycleOptions
): number {
  const price = safeNonNegativeNumber(pricePaise);
  if (price === 0) return 0;

  const cycle = normalizeBillingCycle(rawCycle, opts);
  switch (cycle) {
    case 'YEARLY':
      return price / 12;
    case 'HALF_YEARLY':
      return price / 6;
    case 'QUARTERLY':
      return price / 3;
    case 'MONTHLY':
    case 'UNKNOWN':
    default:
      return price;
  }
}

/**
 * Single-source-of-truth MRR, ARR, Trial Pipeline, and Overdue calculation.
 * Only tenants with status === "ACTIVE" contribute to Active MRR/ARR.
 * Trial orgs are tracked separately in `trialPipelineMonthlyRev*` so they never inflate MRR.
 */
export function computeRevenueMetrics(records: RevenueRecord[]): RevenueMetrics {
  let activeCount = 0;
  let overdueCount = 0;
  let trialCount = 0;
  let activeMonthlyPaise = 0;
  let trialMonthlyPaise = 0;

  for (const rec of records) {
    const tStatus = String(rec.tenantStatus ?? '').trim().toUpperCase();
    const monthlyPaise = toMonthlyPaise(rec.pricePaise, rec.billingCycle, {
      validityDays: rec.validityDays,
      startsAt: rec.startsAt,
      expiresAt: rec.expiresAt
    });

    if (tStatus === 'ACTIVE') {
      activeCount += 1;
      activeMonthlyPaise += monthlyPaise;
    } else if (tStatus === 'TRIAL') {
      trialCount += 1;
      trialMonthlyPaise += monthlyPaise;
    } else if (tStatus === 'OVERDUE') {
      overdueCount += 1;
    }
  }

  const roundedMonthlyPaise = Math.round(activeMonthlyPaise);
  const roundedAnnualPaise = Math.round(activeMonthlyPaise * 12);
  const roundedTrialMonthlyPaise = Math.round(trialMonthlyPaise);

  return {
    activeCount,
    overdueCount,
    trialCount,
    estMonthlyRevPaise: roundedMonthlyPaise,
    estAnnualRevPaise: roundedAnnualPaise,
    trialPipelineMonthlyRevPaise: roundedTrialMonthlyPaise,
    estMonthlyRevInr: Math.round(activeMonthlyPaise / 100),
    estAnnualRevInr: Math.round((activeMonthlyPaise * 12) / 100),
    trialPipelineMonthlyRevInr: Math.round(trialMonthlyPaise / 100),
    estMonthlyRevExactInr: Math.round(activeMonthlyPaise) / 100
  };
}
