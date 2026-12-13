/**
 * GXEON Native x402 Pricing
 * Establishes fixed atomic micro-USDC pricing per capability item.
 */

export interface X402CapabilityPricing {
  serviceId: string;
  unitPriceAtomic: number; // 6 decimals (10000 = $0.01 USDC)
  unitPriceUsdc: number; // Decimal (0.01)
  unit: string;
}

export const X402_PRICING: Record<string, X402CapabilityPricing> = {
  gxeon_json_validate_v1: {
    serviceId: 'gxeon_json_validate_v1',
    unitPriceAtomic: 10000, // 0.01 USDC
    unitPriceUsdc: 0.01,
    unit: 'payload',
  },
  gxeon_csv_audit_v1: {
    serviceId: 'gxeon_csv_audit_v1',
    unitPriceAtomic: 10000,
    unitPriceUsdc: 0.01,
    unit: 'file',
  },
  gxeon_url_verify_v1: {
    serviceId: 'gxeon_url_verify_v1',
    unitPriceAtomic: 25000,
    unitPriceUsdc: 0.025,
    unit: 'url',
  },
};

export const X402_SERVICE_PATHS: Readonly<Record<string, string>> = {
  gxeon_json_validate_v1: '/x402/json-validate',
};

// Historical signed requests remain recoverable, never advertised as new sales.
export const X402_RECOVERY_PATHS: Readonly<Record<string, string>> = {
  gxeon_csv_audit_v1: '/x402/csv-audit',
};

export function getX402Price(
  serviceId: string,
  quantity = 1
): { amountAtomic: string; amountUsdc: number; pricing: X402CapabilityPricing } {
  const pricing = X402_PRICING[serviceId];
  if (!pricing) {
    throw new Error(`Capability ${serviceId} is not available via x402 rail`);
  }

  const cleanQty = Math.max(1, Math.floor(quantity));
  const totalAtomic = cleanQty * pricing.unitPriceAtomic;
  const totalUsdc = totalAtomic / 1_000_000;

  return {
    amountAtomic: String(totalAtomic),
    amountUsdc: totalUsdc,
    pricing,
  };
}

/** New PostgreSQL pilot price. Keep the legacy public x402 route unchanged until
 * outstanding authorizations are reconciled and the production cutover is approved. */
export const JSON_VALIDATE_PILOT_AMOUNT_ATOMIC = '1000';
export function getJsonValidatePilotPrice() {
  return { amountAtomic: JSON_VALIDATE_PILOT_AMOUNT_ATOMIC, amountUsdc: Number(JSON_VALIDATE_PILOT_AMOUNT_ATOMIC) / 1_000_000 };
}
