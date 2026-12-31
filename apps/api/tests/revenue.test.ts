import { describe, expect, it } from 'vitest';
import { computeRevenueMetrics, normalizeBillingCycle, toMonthlyPaise } from '@campus/shared';

describe('Recurring Revenue (MRR / ARR) Normalization', () => {
  it('normalizes billing cycles case-insensitively across variants', () => {
    expect(normalizeBillingCycle('monthly')).toBe('MONTHLY');
    expect(normalizeBillingCycle('MONTHLY')).toBe('MONTHLY');
    expect(normalizeBillingCycle('yearly')).toBe('YEARLY');
    expect(normalizeBillingCycle('annual')).toBe('YEARLY');
    expect(normalizeBillingCycle('Yearly (Annual)')).toBe('YEARLY');
    expect(normalizeBillingCycle('quarterly')).toBe('QUARTERLY');
    expect(normalizeBillingCycle('Half-Yearly')).toBe('HALF_YEARLY');
    expect(normalizeBillingCycle('semi_annual')).toBe('HALF_YEARLY');
    // Legacy DB mismatch: tagged MONTHLY but 365-day validity
    expect(normalizeBillingCycle('MONTHLY', { validityDays: 365 })).toBe('YEARLY');
    expect(
      normalizeBillingCycle('MONTHLY', { startsAt: '2026-12-28', expiresAt: '2027-12-28' })
    ).toBe('YEARLY');
    // Short 61-day trial tagged MONTHLY stays MONTHLY
    expect(
      normalizeBillingCycle('MONTHLY', { validityDays: 30, startsAt: '2026-12-29', expiresAt: '2027-02-28' })
    ).toBe('MONTHLY');
    expect(normalizeBillingCycle('weird-custom')).toBe('UNKNOWN');
  });

  it('converts prices safely to monthly paise with 0 fallback for invalid inputs', () => {
    expect(toMonthlyPaise(149900, 'MONTHLY')).toBe(149900);
    expect(toMonthlyPaise(1299900, 'Yearly (Annual)')).toBeCloseTo(108325, 2);
    expect(toMonthlyPaise(1299900, 'annual')).toBeCloseTo(108325, 2);
    expect(toMonthlyPaise(300000, 'quarterly')).toBe(100000);
    expect(toMonthlyPaise(600000, 'half_yearly')).toBe(100000);
    expect(toMonthlyPaise(0, 'MONTHLY')).toBe(0);
    expect(toMonthlyPaise(null, 'YEARLY')).toBe(0);
    expect(toMonthlyPaise(undefined, 'MONTHLY')).toBe(0);
    expect(toMonthlyPaise('not-a-number', 'MONTHLY')).toBe(0);
    expect(toMonthlyPaise(-5000, 'MONTHLY')).toBe(0);
    expect(toMonthlyPaise(100000, 'UNKNOWN')).toBe(100000);
  });

  it('computes exact MRR = ₹2,582.25 (₹2,582 rounded) for current /super/tenants dataset', () => {
    const metrics = computeRevenueMetrics([
      { tenantStatus: 'ACTIVE', billingCycle: 'Monthly', pricePaise: 149900, validityDays: 30 }, // Alpha Academy
      { tenantStatus: 'ACTIVE', billingCycle: 'Yearly (Annual)', pricePaise: 1299900, validityDays: 365 }, // NMC Campus
      { tenantStatus: 'TRIAL', billingCycle: 'Monthly', pricePaise: 149900, validityDays: 30 }, // JNMC
      { tenantStatus: 'TRIAL', billingCycle: 'Monthly', pricePaise: 149900, validityDays: 30 } // kle techno belgavi
    ]);

    expect(metrics.activeCount).toBe(2);
    expect(metrics.trialCount).toBe(2);
    expect(metrics.overdueCount).toBe(0);
    expect(metrics.estMonthlyRevExactInr).toBeCloseTo(2582.25, 2);
    expect(metrics.estMonthlyRevInr).toBe(2582);
    expect(metrics.estAnnualRevInr).toBe(30987);
    expect(metrics.trialPipelineMonthlyRevInr).toBe(2998);
  });

  it('normalizes legacy DB rows where annual plan has billing_cycle=MONTHLY and validity_days=365', () => {
    const metrics = computeRevenueMetrics([
      { tenantStatus: 'ACTIVE', billingCycle: 'MONTHLY', pricePaise: 149900, validityDays: 30 },
      { tenantStatus: 'ACTIVE', billingCycle: 'MONTHLY', pricePaise: 1299900, validityDays: 365 }
    ]);
    expect(metrics.estMonthlyRevInr).toBe(2582);
  });

  it('excludes Trial, Overdue, Hold, Suspended, Onboarding, and Expired orgs from Active MRR', () => {
    const metrics = computeRevenueMetrics([
      { tenantStatus: 'ACTIVE', billingCycle: 'MONTHLY', pricePaise: 100000 },
      { tenantStatus: 'TRIAL', billingCycle: 'MONTHLY', pricePaise: 500000 },
      { tenantStatus: 'OVERDUE', billingCycle: 'MONTHLY', pricePaise: 200000 },
      { tenantStatus: 'OVERDUE', billingCycle: 'YEARLY', pricePaise: 1200000 },
      { tenantStatus: 'HOLD', billingCycle: 'MONTHLY', pricePaise: 300000 },
      { tenantStatus: 'SUSPENDED', billingCycle: 'MONTHLY', pricePaise: 400000 },
      { tenantStatus: 'EXPIRED', billingCycle: 'MONTHLY', pricePaise: 400000 },
      { tenantStatus: 'ONBOARDING', billingCycle: 'MONTHLY', pricePaise: 400000 }
    ]);
    expect(metrics.activeCount).toBe(1);
    expect(metrics.trialCount).toBe(1);
    expect(metrics.overdueCount).toBe(2);
    expect(metrics.estMonthlyRevInr).toBe(1000);
    expect(metrics.estAnnualRevInr).toBe(12000);
    expect(metrics.trialPipelineMonthlyRevInr).toBe(5000);
  });

  it('handles zero, missing prices, and unknown billing cycles cleanly', () => {
    const metrics = computeRevenueMetrics([
      { tenantStatus: 'ACTIVE', billingCycle: 'UNKNOWN', pricePaise: null },
      { tenantStatus: 'ACTIVE', billingCycle: undefined, pricePaise: undefined },
      { tenantStatus: 'ACTIVE', billingCycle: 'MONTHLY', pricePaise: 0 },
      { tenantStatus: 'ACTIVE', billingCycle: 'mystery', pricePaise: 50000 }
    ]);
    expect(metrics.activeCount).toBe(4);
    expect(metrics.estMonthlyRevInr).toBe(500);
    expect(metrics.estAnnualRevInr).toBe(6000);
  });
});
