import { PaymentAnomalyDetector, TransactionFeatureVector } from '../anomalyDetector';

describe('PaymentAnomalyDetector', () => {
  let detector: PaymentAnomalyDetector;

  beforeEach(() => {
    detector = new PaymentAnomalyDetector([100, 150, 120, 130, 140]);
  });

  test('approves standard live successful transaction', () => {
    const tx: TransactionFeatureVector = {
      orderId: 'ord_123',
      amount: 135,
      currency: 'BRL',
      livemode: true,
      paymentStatus: 'succeeded',
      timestamp: Date.now()
    };

    const report = detector.evaluate(tx);
    expect(report.isAnomalous).toBe(false);
    expect(report.recommendation).toBe('APPROVE');
    expect(report.riskScore).toBe(0);
  });

  test('flags test mode transaction as anomalous', () => {
    const tx: TransactionFeatureVector = {
      orderId: 'ord_124',
      amount: 135,
      currency: 'BRL',
      livemode: false,
      paymentStatus: 'succeeded',
      timestamp: Date.now()
    };

    const report = detector.evaluate(tx);
    expect(report.isAnomalous).toBe(true);
    expect(report.flags).toContain('NON_LIVE_MODE_TRANSACTION');
    expect(report.recommendation).toBe('FLAG_FOR_REVIEW');
  });

  test('rejects zero or negative amount transactions', () => {
    const tx: TransactionFeatureVector = {
      orderId: 'ord_125',
      amount: 0,
      currency: 'BRL',
      livemode: true,
      paymentStatus: 'succeeded',
      timestamp: Date.now()
    };

    const report = detector.evaluate(tx);
    expect(report.isAnomalous).toBe(true);
    expect(report.flags).toContain('ZERO_OR_NEGATIVE_AMOUNT');
    expect(report.recommendation).toBe('REJECT');
    expect(report.riskScore).toBe(1.0);
  });

  test('detects statistical outliers using Z-score', () => {
    const tx: TransactionFeatureVector = {
      orderId: 'ord_126',
      amount: 5000,
      currency: 'BRL',
      livemode: true,
      paymentStatus: 'succeeded',
      timestamp: Date.now()
    };

    const report = detector.evaluate(tx);
    expect(report.isAnomalous).toBe(true);
    expect(report.flags.some(f => f.startsWith('STATISTICAL_OUTLIER_ZSCORE'))).toBe(true);
  });
});
