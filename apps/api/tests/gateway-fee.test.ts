import { describe, expect, it } from 'vitest';
import { computeGatewayFeeBreakdown } from '@campus/shared';

describe('Gateway fee & gross-up math', () => {
  it('computes ₹0 extra for zero-fee methods like UPI or Bank Transfer', () => {
    const out = computeGatewayFeeBreakdown(1_000_000, {
      platformFeePercent: 0,
      gatewayFeePercent: 0,
      gatewayFixedPaise: 0,
      passFeeToPayer: true
    });
    expect(out.isZeroFee).toBe(true);
    expect(out.feePaise).toBe(0);
    expect(out.grossPaise).toBe(1_000_000);
    expect(out.netPaise).toBe(1_000_000);
  });

  it('grosses up Razorpay 2% fee so platform receives exact net receivable after fee deduction', () => {
    const net = 1_000_000; // ₹10,000.00
    const out = computeGatewayFeeBreakdown(net, {
      platformFeePercent: 0,
      gatewayFeePercent: 2.0,
      gatewayFixedPaise: 0,
      passFeeToPayer: true
    });
    expect(out.isZeroFee).toBe(false);
    expect(out.grossPaise).toBe(1_020_408); // ₹10,204.08 -> minus 2% = ₹10,000.00
    expect(out.feePaise).toBe(20_408);
    expect(out.grossPaise - out.feePaise).toBe(net);
  });

  it('does not add fee when passFeeToPayer is false even if gateway fee percent > 0', () => {
    const out = computeGatewayFeeBreakdown(500_000, {
      platformFeePercent: 0,
      gatewayFeePercent: 2.0,
      gatewayFixedPaise: 0,
      passFeeToPayer: false
    });
    expect(out.feePaise).toBe(0);
    expect(out.grossPaise).toBe(500_000);
  });
});
