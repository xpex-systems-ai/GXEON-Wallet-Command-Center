import { describe, it, expect, vi, beforeEach } from 'vitest';
import handler from '../../api/integration-status';
import { FirestoreRestClient } from '../../api/_firestoreRest';

// Mock FirestoreRestClient
vi.mock('../../api/_firestoreRest', () => {
  return {
    FirestoreRestClient: vi.fn().mockImplementation(() => ({
      list: vi.fn(),
      listStrict: vi.fn(),
      get: vi.fn(),
    })),
  };
});

describe('integration-status handler - live payment counting', () => {
  const mockReq = { method: 'GET', query: {} } as any;
  const mockRes = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    setHeader(key: string, value: string) {
      this.headers[key] = value;
    },
    end(payload: string) {
      this.body = payload;
    },
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('counts only live successful payments and pending orders', async () => {
    const mockClientInstance = new FirestoreRestClient() as any;
    // Mock events: one live successful checkout, one test mode checkout
    mockClientInstance.list.mockImplementation((col: string) => {
      if (col === 'stripe_events') {
        return Promise.resolve([
          {
            data: {
              type: 'checkout.session.completed',
              livemode: true,
              payment_status: 'paid',
              currency: 'brl',
              amount_total: 4900,
              metadata: { orderId: 'order_live_1' },
            },
          },
          {
            data: {
              type: 'checkout.session.completed',
              livemode: false,
              payment_status: 'paid',
              currency: 'brl',
              amount_total: 4900,
              metadata: { orderId: 'order_test_1' },
            },
          },
        ]);
      }
      if (col === 'orders') {
        return Promise.resolve([
          {
            data: {
              id: 'order_live_1',
              state: 'PAYMENT_SUCCEEDED',
              stripeSessionId: 'cs_live_123',
              livemode: true,
            },
          },
          {
            data: {
              id: 'order_test_1',
              state: 'CHECKOUT_CREATED',
              stripeSessionId: 'cs_test_456',
              livemode: false,
            },
          },
        ]);
      }
      // Other collections return empty arrays
      return Promise.resolve([]);
    });

    mockClientInstance.listStrict.mockResolvedValue([]);
    mockClientInstance.get.mockResolvedValue(null);

    // Replace the internal client creation with our mock
    vi.spyOn(FirestoreRestClient.prototype, 'list').mockImplementation(mockClientInstance.list);
    vi.spyOn(FirestoreRestClient.prototype, 'listStrict').mockImplementation(mockClientInstance.listStrict);
    vi.spyOn(FirestoreRestClient.prototype, 'get').mockImplementation(mockClientInstance.get);

    await handler(mockReq, mockRes);

    const response = JSON.parse(mockRes.body);
    expect(response.metrics.successfulPayments).toBe(1);
    expect(response.metrics.pendingPayments).toBe(0); // only test order is pending, should be excluded
  });
});