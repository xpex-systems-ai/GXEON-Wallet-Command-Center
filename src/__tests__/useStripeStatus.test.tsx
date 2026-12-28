import { renderHook, act } from '@testing-library/react-hooks';
import { useStripeStatus } from '../hooks/useStripeStatus';

// Mock global fetch
const mockFetch = jest.fn();
global.fetch = mockFetch as any;

const mockSuccessResponse = {
  stripeEnvironment: 'LIVE',
  stripeConfigured: true,
  webhookConfigured: true,
  liveWebhookConfigured: true,
  firestoreConnected: true,
  successfulPayments: 5,
  pendingPayments: 0,
  stripeNetRevenue: 'R$10.00',
  creditsSold: 0,
  creditsConsumed: 0,
  jobsDelivered: 0,
  buyers: 1,
};

describe('useStripeStatus', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test('returns loading then status on success', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => mockSuccessResponse,
    });

    const { result, waitForNextUpdate } = renderHook(() => useStripeStatus());

    expect(result.current.loading).toBe(true);
    expect(result.current.status).toBeUndefined();

    await waitForNextUpdate();

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.status).toEqual(mockSuccessResponse);
  });

  test('handles fetch error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const { result, waitForNextUpdate } = renderHook(() => useStripeStatus());

    await waitForNextUpdate();

    expect(result.current.loading).toBe(false);
    expect(result.current.status).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error?.message).toBe('Network error');
  });

  test('handles non‑200 response', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });

    const { result, waitForNextUpdate } = renderHook(() => useStripeStatus());

    await waitForNextUpdate();

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error?.message).toBe('HTTP 500');
  });
});
