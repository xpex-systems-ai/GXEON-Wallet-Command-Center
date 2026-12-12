import type { X402PaymentIntent, X402SettlementRecord, X402Receipt, MachineRevenueRecord } from './x402/types.js';

import type { IAgentEconomyStore } from './store.js';
import type { JobResult } from './types.js';
import { JSON_VALIDATE_PILOT_AMOUNT_ATOMIC } from './x402/pricing.js';

type JsonRecord = Record<string, unknown>;
export type X402ExecutionStore = Pick<IAgentEconomyStore,
  'getX402PaymentIntent' | 'reserveX402PaymentIntent' | 'setX402PaymentTransaction' |
  'getX402Settlement' | 'commitX402Delivery' | 'getX402Receipt' | 'getJobResult' | 'recordSecurityEvent'>;

export interface JsonValidateDelivery {
  settlement: X402SettlementRecord;
  receipt: X402Receipt;
  revenue: MachineRevenueRecord;
  job: JsonRecord & { jobId: string };
  result: JsonRecord & { jobId: string };
  outbox: {
    eventId: string;
    idempotencyKey: string;
    eventType: string;
    payload: JsonRecord;
  };
}

export interface JsonValidatePostgresConfig {
  url?: string;
  secretKey?: string;
  fetchImpl?: typeof fetch;
  commercialPilot?: boolean;
}

/**
 * Server-only PostgreSQL persistence boundary for JSON Validate.
 * Uses narrowly scoped Supabase RPCs; never import this module into browser code.
 * The secret key must belong to the approved environment-specific project and remain server-side only.
 */
export class JsonValidatePostgresAdapter implements X402ExecutionStore {
  private readonly url: string;
  private readonly secretKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly commercialPilot: boolean;

  constructor(config: JsonValidatePostgresConfig = {}) {
    // No privileged adapter in deployed Preview, including injected fetches.
    if (process.env.VERCEL_ENV === 'preview') {
      throw new Error('JSON_VALIDATE_PREVIEW_DATABASE_ACCESS_DISABLED');
    }
    this.url = (config.url ?? process.env.JSON_VALIDATE_SUPABASE_URL ?? '').replace(/\/$/, '');
    this.secretKey = config.secretKey ?? process.env.JSON_VALIDATE_SUPABASE_SECRET_KEY ?? '';
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.commercialPilot = config.commercialPilot === true;

    if (!this.url || !this.secretKey) {
      throw new Error('JSON_VALIDATE_POSTGRES_NOT_CONFIGURED');
    }
    let endpoint: URL;
    try {
      endpoint = new URL(this.url);
    } catch {
      throw new Error('JSON_VALIDATE_SUPABASE_URL_INVALID');
    }
    // Production must never use the migration Preview database. Pin the
    // separately approved project ref before any server credential is sent.
    const previewRef = 'dujwusbdlsszfjbqifzo';
    const production = process.env.VERCEL_ENV === 'production';
    const productionRef = process.env.JSON_VALIDATE_PRODUCTION_PROJECT_REF?.trim() ?? '';
    if (production && (!/^[a-z0-9]{20}$/.test(productionRef) || productionRef === previewRef)) {
      throw new Error('JSON_VALIDATE_PRODUCTION_PROJECT_NOT_APPROVED');
    }
    const approvedHost = (production ? productionRef : previewRef) + '.supabase.co';
    if (endpoint.protocol !== 'https:' ||
        !/^[a-z0-9]+\.supabase\.co$/.test(endpoint.hostname) ||
        endpoint.username || endpoint.password || endpoint.port ||
        endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
        ((production || !config.fetchImpl) && endpoint.hostname !== approvedHost)) {
      throw new Error('JSON_VALIDATE_SUPABASE_URL_INVALID');
    }
    this.url = endpoint.origin;
    if (!this.secretKey.startsWith('sb_secret_')) {
      throw new Error('JSON_VALIDATE_REQUIRES_SERVER_SECRET_KEY_NOT_PUBLIC_KEY');
    }
  }

  private async rpc<T>(name: string, body: JsonRecord): Promise<T> {
    const response = await this.fetchImpl(`${this.url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: this.secretKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Never propagate database response bodies: they can contain private financial data.
      throw new Error(`JSON_VALIDATE_POSTGRES_RPC_${name.toUpperCase()}_FAILED_${response.status}`);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }

  async health() {
    const result = await this.rpc<{
      database: string;
      schemaVersion: string;
      pilotAmountAtomic: string;
      reservationAvailable: boolean;
      runtimeAvailable: boolean;
      rlsEnabled: boolean;
    }>('json_validate_runtime_health', {});
    if (result?.database !== 'postgresql' ||
        result.schemaVersion !== '20261211183000' ||
        result.pilotAmountAtomic !== JSON_VALIDATE_PILOT_AMOUNT_ATOMIC ||
        result.reservationAvailable !== true ||
        result.runtimeAvailable !== true ||
        result.rlsEnabled !== true) {
      throw new Error('JSON_VALIDATE_POSTGRES_SCHEMA_NOT_READY');
    }
    return { database: 'postgresql' as const, ready: true as const };
  }

  pilotHealth() {
    return this.rpc<{limit: number; reserved: number; remaining: number}>('json_validate_pilot_health', {});
  }

  cashEvidence(limit = 50, after = '') {
    return this.rpc<{serviceId: string; source: string; cashEngineAcceptance: string; nextCursor: string | null; records: JsonRecord[]}>(
      'json_validate_cash_evidence',
      { p_limit: Math.max(1, Math.min(100, Math.floor(limit))), p_after: after },
    );
  }

  reservePaymentIntent(intent: X402PaymentIntent, payload: JsonRecord = {}) {
    return this.rpc<JsonRecord>('json_validate_reserve_payment_intent', {
      p_id: intent.id,
      p_request_hash: intent.requestHash,
      p_first_block: intent.firstBlock,
      p_payload: payload,
    });
  }

  reservePaymentIntentOnce(intent: X402PaymentIntent, payload: JsonRecord = {}) {
    return this.rpc<{ created: boolean; record: X402PaymentIntent }>(
      'json_validate_reserve_payment_intent_once',
      {
        p_id: intent.id,
        p_request_hash: intent.requestHash,
        p_first_block: intent.firstBlock,
        p_payload: payload,
      },
    );
  }

  bindVerifiedTransaction(intentId: string, txHash: string) {
    return this.rpc<JsonRecord>('json_validate_bind_verified_transaction', {
      p_id: intentId,
      p_tx_hash: txHash.toLowerCase(),
    });
  }

  claimSettlement(settlement: X402SettlementRecord) {
    return this.rpc<{ claimed: boolean; record: X402SettlementRecord }>(
      'json_validate_claim_settlement',
      {
        p_tx_hash: settlement.txHash.toLowerCase(),
        p_settlement_id: settlement.settlementId,
        p_record: settlement as unknown as JsonRecord,
      },
    );
  }

  commitDelivery(delivery: JsonValidateDelivery) {
    return this.rpc<boolean>('json_validate_commit_delivery', {
      p_settlement: delivery.settlement,
      p_receipt: delivery.receipt,
      p_revenue: delivery.revenue,
      p_job: delivery.job,
      p_result: delivery.result,
      p_outbox: delivery.outbox,
    });
  }

  getX402PaymentIntent(id: string) {
    return this.rpc<X402PaymentIntent | null>('json_validate_get_intent', { p_id: id });
  }

  async reserveX402PaymentIntent(intent: X402PaymentIntent) {
    try {
      return this.commercialPilot
        ? await this.rpc<{ created: boolean; record: X402PaymentIntent }>('json_validate_reserve_pilot_intent', {
          p_id: intent.id, p_request_hash: intent.requestHash, p_first_block: intent.firstBlock,
        })
        : await this.reservePaymentIntentOnce(intent);
    } catch (error) {
      // A concurrent conflicting reservation must be reported to the verifier,
      // never interpreted as permission to submit a second payment.
      if (!(error instanceof Error) ||
          !['JSON_VALIDATE_POSTGRES_RPC_JSON_VALIDATE_RESERVE_PAYMENT_INTENT_ONCE_FAILED_409', 'JSON_VALIDATE_POSTGRES_RPC_JSON_VALIDATE_RESERVE_PILOT_INTENT_FAILED_409'].includes(error.message)) throw error;
      const record = await this.getX402PaymentIntent(intent.id);
      if (!record) throw error;
      return { created: false, record };
    }
  }

  async setX402PaymentTransaction(id: string, txHash: string): Promise<void> {
    await this.bindVerifiedTransaction(id, txHash);
  }

  getX402Settlement(txHash: string) {
    return this.rpc<X402SettlementRecord | null>('json_validate_get_settlement', { p_tx_hash: txHash.toLowerCase() });
  }

  getX402Receipt(receiptId: string) {
    return this.rpc<X402Receipt | null>('json_validate_get_receipt', { p_receipt_id: receiptId });
  }

  getJobResult(jobId: string) {
    return this.rpc<JobResult | null>('json_validate_get_result', { p_job_id: jobId });
  }

  commitX402Delivery(delivery: Parameters<X402ExecutionStore['commitX402Delivery']>[0]) {
    const { settlement, receipt, revenue, job, result } = delivery;
    if (settlement.serviceId !== 'gxeon_json_validate_v1') throw new Error('JSON_VALIDATE_SERVICE_MISMATCH');
    const idempotencyKey = 'json_validate:' + settlement.txHash.toLowerCase();
    return this.rpc<boolean>('json_validate_commit_verified_delivery', {
      p_settlement: settlement,
      p_receipt: receipt,
      p_revenue: revenue,
      p_job: job,
      p_result: result,
      p_outbox: {
        eventId: idempotencyKey,
        idempotencyKey,
        eventType: 'json_validate.delivery.completed',
        payload: { txHash: settlement.txHash, receiptId: receipt.receiptId, revenueId: revenue.revenueId, amountAtomic: revenue.amountAtomic, network: revenue.network, serviceId: revenue.serviceId },
      },
    });
  }

  recoverPendingDeliveries(limit = 50) {
    return this.rpc<JsonRecord[]>('json_validate_recover_pending_deliveries', {
      p_limit: Math.max(1, Math.min(200, Math.floor(limit))),
    });
  }

  recoverPendingOutbox(limit = 50) {
    return this.rpc<JsonRecord[]>('json_validate_recover_pending_outbox', {
      p_limit: Math.max(1, Math.min(200, Math.floor(limit))),
    });
  }

  recordSecurityEvent(
    type: 'replaysBlocked' | 'invalidPaymentsBlocked' | 'circuitBreakerEvents' | 'paymentChallenges',
    reference?: string,
    metadata: JsonRecord = {},
  ) {
    return this.rpc<undefined>('json_validate_record_security_event', {
      p_type: type,
      p_reference: reference ?? null,
      p_metadata: metadata,
    });
  }
}

export function isJsonValidatePostgresConfigured(): boolean {
  return Boolean(
    process.env.JSON_VALIDATE_SUPABASE_URL &&
    process.env.JSON_VALIDATE_SUPABASE_SECRET_KEY &&
    process.env.NODE_ENV !== 'test'
  );
}
