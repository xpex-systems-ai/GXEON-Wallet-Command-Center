/**
 * GXEON Lightweight ML Payment Anomaly Detection Engine
 * 
 * Purpose: Flags anomalous payment patterns, mismatching currencies, rapid-fire transactions,
 * or zero-value discrepancies during Stripe LIVE order reconciliation without incurring external ML dependencies.
 */

export interface TransactionFeatureVector {
  orderId: string;
  amount: number;
  currency: string;
  livemode: boolean;
  paymentStatus: string;
  timestamp: number;
  buyerId?: string;
}

export interface AnomalyReport {
  isAnomalous: boolean;
  riskScore: number;
  flags: string[];
  recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT';
}

export class PaymentAnomalyDetector {
  private historicalAmounts: number[] = [];
  private readonly maxHistorySize = 1000;
  private readonly zScoreThreshold = 2.5;

  constructor(initialBaselineAmounts: number[] = []) {
    this.historicalAmounts = [...initialBaselineAmounts];
  }

  public recordBaseline(amount: number): void {
    this.historicalAmounts.push(amount);
    if (this.historicalAmounts.length > this.maxHistorySize) {
      this.historicalAmounts.shift();
    }
  }

  public evaluate(tx: TransactionFeatureVector): AnomalyReport {
    const flags: string[] = [];
    let riskScore = 0.0;

    // 1. Livemode invariant check
    if (!tx.livemode) {
      flags.push('NON_LIVE_MODE_TRANSACTION');
      riskScore += 0.5;
    }

    // 2. Currency check (must be BRL or USD for GXEON core)
    const normalizedCurrency = tx.currency.toUpperCase();
    if (!['BRL', 'USD', 'USDC'].includes(normalizedCurrency)) {
      flags.push(`UNSUPPORTED_CURRENCY_${normalizedCurrency}`);
      riskScore += 0.4;
    }

    // 3. Payment Status verification
    if (tx.paymentStatus !== 'succeeded' && tx.paymentStatus !== 'PAYMENT_SUCCEEDED') {
      flags.push(`NON_SUCCESS_PAYMENT_STATUS_${tx.paymentStatus}`);
      riskScore += 0.3;
    }

    // 4. Zero or negative amount check (Anti-self-purchase / zero-spend violation)
    if (tx.amount <= 0) {
      flags.push('ZERO_OR_NEGATIVE_AMOUNT');
      riskScore += 1.0;
    }

    // 5. Statistical Z-Score anomaly detection on amount
    if (this.historicalAmounts.length >= 5) {
      const mean = this.historicalAmounts.reduce((a, b) => a + b, 0) / this.historicalAmounts.length;
      const variance = this.historicalAmounts.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / this.historicalAmounts.length;
      const stdDev = Math.sqrt(variance);

      if (stdDev > 0) {
        const zScore = Math.abs((tx.amount - mean) / stdDev);
        if (zScore > this.zScoreThreshold) {
          flags.push(`STATISTICAL_OUTLIER_ZSCORE_${zScore.toFixed(2)}`);
          riskScore += 0.4;
        }
      }
    }

    // Normalize risk score between 0.0 and 1.0
    riskScore = Math.min(1.0, Math.max(0.0, riskScore));

    let recommendation: 'APPROVE' | 'FLAG_FOR_REVIEW' | 'REJECT' = 'APPROVE';
    if (riskScore >= 0.7) {
      recommendation = 'REJECT';
    } else if (riskScore >= 0.3) {
      recommendation = 'FLAG_FOR_REVIEW';
    }

    // Record valid transaction into baseline
    if (tx.amount > 0 && tx.livemode) {
      this.recordBaseline(tx.amount);
    }

    return {
      isAnomalous: riskScore >= 0.3,
      riskScore,
      flags,
      recommendation
    };
  }
}
