import React from 'react';
import { useStripeStatus } from '../hooks/useStripeStatus';

export const StripeStatusCard: React.FC = () => {
  const { status, loading, error } = useStripeStatus();

  if (loading) return <div className="p-4 text-sm text-gray-500">Loading Stripe status…</div>;
  if (error) return <div className="p-4 text-sm text-red-600">Error loading status: {error.message}</div>;
  if (!status) return <div className="p-4 text-sm text-gray-500">No status available</div>;

  const { stripeEnvironment, stripeConfigured, webhookConfigured, liveWebhookConfigured, firestoreConnected, successfulPayments, pendingPayments, stripeNetRevenue } = status;

  const envColor = stripeEnvironment === 'LIVE' ? 'text-green-600' : 'text-yellow-600';

  return (
    <div className="border rounded p-4 shadow-sm bg-white">
      <h3 className="font-semibold mb-2">Stripe Integration Status</h3>
      <ul className="space-y-1 text-sm">
        <li className={envColor}>Environment: {stripeEnvironment}</li>
        <li>Configured: {stripeConfigured ? '✅' : '❌'}</li>
        <li>Webhook: {webhookConfigured ? '✅' : '❌'}</li>
        <li>Live Webhook: {liveWebhookConfigured ? '✅' : '❌'}</li>
        <li>Firestore Connected: {firestoreConnected ? '✅' : '❌'}</li>
        <li>Successful Payments: {successfulPayments}</li>
        <li>Pending Payments: {pendingPayments}</li>
        <li>Net Revenue: {stripeNetRevenue}</li>
      </ul>
    </div>
  );
};
