import { useEffect, useState } from 'react';

export interface StripeIntegrationStatus {
  stripeEnvironment: string;
  stripeConfigured: boolean;
  webhookConfigured: boolean;
  liveWebhookConfigured: boolean;
  firestoreConnected: boolean;
  successfulPayments: number;
  pendingPayments: number;
  stripeNetRevenue: string;
  creditsSold: number;
  creditsConsumed: number;
  jobsDelivered: number;
  buyers: number;
}

export interface UseStripeStatusResult {
  status?: StripeIntegrationStatus;
  loading: boolean;
  error?: Error;
}

export function useStripeStatus(): UseStripeStatusResult {
  const [status, setStatus] = useState<StripeIntegrationStatus | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<Error | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    async function fetchStatus() {
      try {
        const res = await fetch('/api/integration-status');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: StripeIntegrationStatus = await res.json();
        if (!cancelled) {
          setStatus(data);
          setError(undefined);
        }
      } catch (err) {
        if (!cancelled) setError(err as Error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  return { status, loading, error };
}
