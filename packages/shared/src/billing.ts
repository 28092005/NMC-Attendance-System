export interface GatewayFeeConfig {
  platformFeePercent: number;
  gatewayFeePercent: number;
  gatewayFixedPaise: number;
  passFeeToPayer: boolean;
}

export interface GatewayFeeBreakdown {
  netPaise: number;
  feePaise: number;
  grossPaise: number;
  totalFeePercent: number;
  isZeroFee: boolean;
}

/**
 * Calculates the grossed-up total payable by the organization when fees are passed through,
 * ensuring the platform receives the exact net bill amount after gateway + platform charges.
 *
 * Formula when passFeeToPayer is enabled and totalFeePercent > 0 or fixed > 0:
 *   gross = round((net + fixed) / (1 - r))
 *   fee   = gross - net
 */
export function computeGatewayFeeBreakdown(
  netPaiseRaw: number,
  cfg: GatewayFeeConfig
): GatewayFeeBreakdown {
  const netPaise = Math.max(0, Math.round(Number(netPaiseRaw) || 0));
  const platformPct = Math.max(0, Number(cfg.platformFeePercent) || 0);
  const gatewayPct = Math.max(0, Number(cfg.gatewayFeePercent) || 0);
  const fixedPaise = Math.max(0, Math.round(Number(cfg.gatewayFixedPaise) || 0));
  const totalFeePercent = Number((platformPct + gatewayPct).toFixed(2));
  const r = Math.min(0.49, totalFeePercent / 100);

  if (netPaise === 0 || (r === 0 && fixedPaise === 0)) {
    return {
      netPaise,
      feePaise: 0,
      grossPaise: netPaise,
      totalFeePercent: 0,
      isZeroFee: true
    };
  }

  if (!cfg.passFeeToPayer) {
    return {
      netPaise,
      feePaise: 0,
      grossPaise: netPaise,
      totalFeePercent,
      isZeroFee: false
    };
  }

  const grossPaise = Math.round((netPaise + fixedPaise) / (1 - r));
  const feePaise = Math.max(0, grossPaise - netPaise);
  return {
    netPaise,
    feePaise,
    grossPaise,
    totalFeePercent,
    isZeroFee: false
  };
}
