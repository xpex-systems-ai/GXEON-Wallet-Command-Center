import type { IAgentEconomyStore } from '../store.js';
import type { OutboxJob } from '../types.js';
import type { MachineRevenueRecord, X402Receipt, X402SettlementRecord } from './types.js';

/**
 * Narrow downstream contract for x402 delivery events.
 *
 * An adapter must persist the event idempotently, keyed by `event.outboxId`, and only then
 * return an acknowledgement that echoes that key. GXEON marks an event processed ONLY on such
 * an acknowledgement. No approved target write contract exists in this repository yet, so
 * `getApprovedX402OutboxAdapter()` returns null and events stay durably PENDING.
 */
export interface X402OutboxAckResult {
  acknowledged: true;
  /** Downstream record identifier proving durable persistence. */
  ackId: string;
  /** Must equal the event's outboxId: proves the downstream write was keyed idempotently. */
  idempotencyKey: string;
}

export interface X402OutboxDeliveryAdapter {
  deliver(event: OutboxJob): Promise<X402OutboxAckResult>;
}

/** No downstream (Cash Engine / ledger) write contract is approved in code: nothing to deliver to. */
export function getApprovedX402OutboxAdapter(): X402OutboxDeliveryAdapter | null {
  return null;
}

export function buildX402DeliveryOutbox(params: {
  settlement: X402SettlementRecord;
  receipt: X402Receipt;
  revenue: MachineRevenueRecord;
}): OutboxJob {
  const { settlement, receipt, revenue } = params;
  return {
    // Deterministic: one event per settlement, so a replayed commit can never add a second.
    outboxId: 'out_x402_' + settlement.settlementId,
    jobId: receipt.jobId,
    status: 'PENDING',
    attemptCount: 0,
    createdAt: receipt.createdAt,
    kind: 'X402_DELIVERY',
    payload: {
      settlementId: settlement.settlementId,
      txHash: settlement.txHash,
      network: settlement.network,
      asset: settlement.asset,
      payer: settlement.payer,
      recipient: settlement.recipient,
      serviceId: settlement.serviceId,
      amountAtomic: settlement.amountAtomic,
      receiptId: receipt.receiptId,
      revenueId: revenue.revenueId,
    },
  };
}

/** Durable pending reader for x402 delivery events (excludes job-dispatch events). */
export async function listPendingX402Outbox(store: IAgentEconomyStore): Promise<OutboxJob[]> {
  return (await store.listPendingOutbox()).filter(event => event.kind === 'X402_DELIVERY');
}

export interface X402OutboxDispatchSummary {
  pending: number;
  acknowledged: number;
  failed: number;
  /** True when no approved adapter is configured: events were left untouched. */
  noAdapter: boolean;
}

export async function dispatchPendingX402Outbox(
  store: IAgentEconomyStore,
  adapter: X402OutboxDeliveryAdapter | null = getApprovedX402OutboxAdapter()
): Promise<X402OutboxDispatchSummary> {
  const events = await listPendingX402Outbox(store);
  const summary: X402OutboxDispatchSummary = { pending: events.length, acknowledged: 0, failed: 0, noAdapter: adapter === null };
  if (!adapter) return summary;

  for (const event of events) {
    const attemptedAt = new Date().toISOString();
    let ack: X402OutboxAckResult | null = null;
    try {
      const candidate = await adapter.deliver(structuredClone(event));
      if (candidate?.acknowledged === true && typeof candidate.ackId === 'string' && candidate.ackId.length > 0 &&
          candidate.idempotencyKey === event.outboxId) {
        ack = candidate;
      }
    } catch {
      ack = null;
    }
    if (ack) {
      await store.updateOutboxStatus(event.outboxId, 'COMPLETED', {
        attemptCount: event.attemptCount + 1, lastAttemptAt: attemptedAt, ackId: ack.ackId, ackedAt: new Date().toISOString(),
      });
      summary.acknowledged++;
    } else {
      // No valid acknowledgement: stay PENDING so a later run retries.
      await store.updateOutboxStatus(event.outboxId, 'PENDING', {
        attemptCount: event.attemptCount + 1, lastAttemptAt: attemptedAt,
      });
      summary.failed++;
    }
  }
  return summary;
}
