import type { X402PaymentIntent, X402SettlementRecord, X402Receipt, MachineRevenueRecord } from './x402/types.js';

type JsonRecord = Record<string, unknown>;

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
}

/**
 * Server-only PostgreSQL persistence boundary for JSON Validate.
 * Uses narrowly scoped Supabase RPCs; never import this module into browser code.
 * The secret key must be unique to the Preview project and stored server-side only.
 */
export class JsonValidatePostgresAdapter {
  private readonly url: string;
  private readonly secretKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: JsonValidatePostgresConfig = {}) {
    this.url = (config.url ?? process.env.JSON_VALIDATE_SUPABASE_URL ?? '').replace(/\/$/, '');
    this.secretKey = config.secretKey ?? process.env.JSON_VALIDATE_SUPABASE_SECRET_KEY ?? '';
    this.fetchImpl = config.fetchImpl ?? fetch;

    if (!this.url || !this.secretKey) {
      throw new Error('JSON_VALIDATE_POSTGRES_NOT_CONFIGURED');
    }
    if (!/^https:\/\//.test(this.url)) {
      throw new Error('JSON_VALIDATE_SUPABASE_URL_MUST_USE_HTTPS');
    }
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
      reservationAvailable: boolean;
      rlsEnabled: boolean;
    }>('json_validate_runtime_health', {});
    if (result?.database !== 'postgresql' ||
        result.schemaVersion !== '20261211170100' ||
        result.reservationAvailable !== true ||
        result.rlsEnabled !== true) {
      throw new Error('JSON_VALIDATE_POSTGRES_SCHEMA_NOT_READY');
    }
    return { database: 'postgresql' as const, ready: true as const };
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
