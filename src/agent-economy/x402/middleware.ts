import { getAgentEconomyStore } from '../store.js';
import { executeCsvAuditWorker, type CsvAuditInput } from '../workers/csvAuditWorker.js';
import { executeJsonValidateWorker, type JsonValidateInput } from '../workers/jsonValidateWorker.js';
import { getNetwork } from './networks.js';
import { canonicalHash } from './canonical.js';
import { buildX402DeliveryOutbox } from './outbox.js';
import { getX402Price, X402_SERVICE_PATHS } from './pricing.js';
import { createX402Receipt } from './receipt.js';
import { describeX402Service } from './discovery.js';
import { getX402Readiness, X402_BASE_NETWORK } from './readiness.js';
import { getPaymentPayload, verifyX402Settlement } from './settlementVerifier.js';
import type {
  MachineRevenueRecord, X402AcceptOption, X402Challenge, X402Receipt, X402SettlementRecord, X402SettlementResponse,
} from './types.js';

export interface X402HandlerResult {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-402-Version': '2' };
const ACTIVE_SERVICES = Object.keys(X402_SERVICE_PATHS);

function response(statusCode: number, body: unknown, headers?: Record<string, string>): X402HandlerResult {
  return { statusCode, headers: { ...JSON_HEADERS, ...headers }, body };
}

function deliveryResponse(receipt: X402Receipt, result: unknown) {
  const settlement: X402SettlementResponse = {
    x402Version: 2,
    status: 'SUCCESS',
    success: true,
    transaction: receipt.txHash,
    network: receipt.network,
    payer: receipt.buyer,
    settlementId: receipt.settlementId,
    txHash: receipt.txHash,
    blockNumber: receipt.blockNumber,
    receiptId: receipt.receiptId,
    amountUsdc: receipt.amountUsdc,
    serviceId: receipt.serviceId,
    timestamp: receipt.createdAt,
  };
  const paymentResponse = Buffer.from(JSON.stringify(settlement)).toString('base64');
  return response(200, { status: 'SUCCESS', serviceId: receipt.serviceId, result, receipt }, {
    'PAYMENT-RESPONSE': paymentResponse,
    'X-402-Receipt': receipt.receiptId,
    'X-402-Settlement': receipt.settlementId,
  });
}

function retryDelivery(error: string, message: string, retryAfter: string): X402HandlerResult {
  return response(503, {
    error,
    message,
    retry: { method: 'POST', reuseRequestBody: true, reusePaymentSignature: true },
  }, { 'Retry-After': retryAfter });
}

/**
 * Documented non-terminal state: payment is reserved or in flight and may already be on chain.
 * HTTP 202, never 503. It carries no PAYMENT-RESPONSE, receipt or revenue; the buyer must NOT sign again.
 */
function pendingResponse(settlementId: string): X402HandlerResult {
  return response(202, {
    status: 'PENDING',
    code: 'SETTLEMENT_PENDING',
    message: 'Payment is recorded and settling on Base. Retry the exact same request body with the exact same PAYMENT-SIGNATURE header; do not sign a new payment.',
    settlementId,
    retry: { method: 'POST', reuseRequestBody: true, reusePaymentSignature: true, signNewPayment: false, afterSeconds: 30 },
  }, { 'Retry-After': '30' });
}

async function replayDelivery(store: ReturnType<typeof getAgentEconomyStore>, settlement: X402SettlementRecord) {
  const [receipt, jobResult] = await Promise.all([
    settlement.receiptId ? store.getX402Receipt(settlement.receiptId) : null,
    settlement.jobId ? store.getJobResult(settlement.jobId) : null,
  ]);
  if (!receipt || !jobResult || jobResult.results.length === 0) {
    return retryDelivery('DELIVERY_UNAVAILABLE', 'Retry the original request.', '5');
  }
  return deliveryResponse(receipt, jobResult.results[0]);
}

export async function handleX402CapabilityExecution(options: {
  serviceId: string;
  input: unknown;
  headers: Record<string, string | string[] | undefined>;
  resourceUrl: string;
}): Promise<X402HandlerResult> {
  const { serviceId, input, headers, resourceUrl } = options;
  const discovery = ACTIVE_SERVICES.includes(serviceId) ? describeX402Service(serviceId, resourceUrl) : null;
  if (!discovery) {
    return response(404, { error: 'UNSUPPORTED_CAPABILITY', message: 'This capability is unavailable over x402.' });
  }

  const readiness = await getX402Readiness();
  if (!readiness.enabled) return response(503, { error: readiness.error, message: readiness.reason });

  const store = getAgentEconomyStore();
  const { amountAtomic, amountUsdc } = getX402Price(serviceId);
  const base = getNetwork(X402_BASE_NETWORK)!;
  const requirements: X402AcceptOption = {
    scheme: 'exact',
    network: X402_BASE_NETWORK,
    asset: base.usdcAsset,
    amount: amountAtomic,
    payTo: readiness.payTo,
    maxTimeoutSeconds: 60,
    extra: { name: 'USD Coin', version: '2', assetTransferMethod: 'eip3009' },
  };
  const signatureHeader = Object.entries(headers).find(([key]) => key.toLowerCase() === 'payment-signature')?.[1];
  const payment = typeof signatureHeader === 'string'
    ? getPaymentPayload(signatureHeader.trim(), requirements, resourceUrl)
    : null;
  if (!payment) {
    const challenge: X402Challenge = {
      x402Version: 2,
      status: 402,
      title: 'Payment Required',
      error: signatureHeader ? 'PAYMENT_VERIFICATION_FAILED' : 'Payment signature required.',
      ...discovery,
      serviceId,
      accepts: [requirements],
    };
    const encoded = Buffer.from(JSON.stringify(challenge), 'utf8').toString('base64');
    return response(402, challenge, { 'PAYMENT-REQUIRED': encoded });
  }

  let data: Record<string, unknown>;
  let inputHash: string;
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a JSON object.');
    data = input as Record<string, unknown>;
    const serialized = JSON.stringify(data);
    if (Buffer.byteLength(serialized, 'utf8') > 256 * 1024) throw new Error('Request exceeds the 256 KiB limit.');
    if (!Object.prototype.hasOwnProperty.call(data, 'payload') && typeof data.rawJson !== 'string') {
      throw new Error('Provide the JSON to validate in the payload field.');
    }
    if (data.schema !== undefined) {
      if (!data.schema || typeof data.schema !== 'object' || Array.isArray(data.schema)) {
        throw new Error('Schema must be a JSON object.');
      }
      const schema = data.schema as Record<string, unknown>;
      if (schema.required !== undefined &&
          (!Array.isArray(schema.required) || !schema.required.every(field => typeof field === 'string'))) {
        throw new Error('Schema required must be an array of strings.');
      }
      if (schema.properties !== undefined) {
        if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
          throw new Error('Schema properties must be an object.');
        }
        for (const definition of Object.values(schema.properties as Record<string, unknown>)) {
          if (!definition || typeof definition !== 'object' || Array.isArray(definition) ||
              ((definition as Record<string, unknown>).type !== undefined &&
               typeof (definition as Record<string, unknown>).type !== 'string')) {
            throw new Error('Each schema property must be an object with an optional string type.');
          }
        }
      }
    }
    // Canonical (key-order independent) so reordered but equal bodies share one identity.
    inputHash = canonicalHash(data);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Invalid capability input.';
    return response(400, { error: 'INVALID_INPUT', message });
  }

  // The payment terms are bound separately (payment identity); this hash covers service + body only.
  const requestHash = canonicalHash({ serviceId, input: data });
  // Discovery metadata can change after a payment intent has been reserved.
  const paymentResult = await verifyX402Settlement({ ...payment, ...discovery }, { serviceId, resourceUrl, requestHash });
  if (paymentResult.kind === 'pending') return pendingResponse(paymentResult.settlementId);
  if (paymentResult.kind === 'delivered') return replayDelivery(store, paymentResult.settlement);
  if (paymentResult.kind === 'conflict') {
    await store.recordSecurityEvent('replaysBlocked');
    return response(409, { error: 'PAYMENT_ALREADY_BOUND', message: 'The payment is bound to a different request.' });
  }
  if (paymentResult.kind === 'invalid') {
    await store.recordSecurityEvent('invalidPaymentsBlocked');
    return response(402, { error: 'PAYMENT_VERIFICATION_FAILED', message: paymentResult.message });
  }

  let result: ReturnType<typeof executeCsvAuditWorker> | ReturnType<typeof executeJsonValidateWorker>;
  try {
    if (serviceId === 'gxeon_csv_audit_v1') {
      result = executeCsvAuditWorker(data as unknown as CsvAuditInput);
    } else {
      result = executeJsonValidateWorker({
        payload: typeof data.rawJson === 'string' ? data.rawJson : data.payload,
        schema: data.schema as JsonValidateInput['schema'],
      });
    }
  } catch {
    // Payment is already confirmed. Keep the authorization/transaction recoverable
    // and let the buyer retry the exact same request and signature for delivery.
    return retryDelivery('DELIVERY_UNAVAILABLE', 'Payment is confirmed; retry the original request and payment signature.', '5');
  }

  const { settlementId, txHash, blockNumber } = paymentResult.proof;
  const jobId = 'job_x402_' + txHash.slice(2);
  const payer = payment.payload.authorization.from;
  const receipt = createX402Receipt({
    buyer: payer, serviceId, quantity: 1, amountAtomic, network: X402_BASE_NETWORK,
    settlementId, txHash, blockNumber, jobId, result,
  });
  const now = receipt.createdAt;
  const passed = 'valid' in result ? result.valid : result.qualityPass;

  const settlement: X402SettlementRecord = {
    txHash, settlementId, network: X402_BASE_NETWORK, payer, recipient: readiness.payTo,
    asset: requirements.asset, amountAtomic, amountUsdc, serviceId, quantity: 1,
    state: 'DELIVERED', claimedAt: now, blockNumber, jobId, receiptId: receipt.receiptId,
  };
  const revenue: MachineRevenueRecord = {
    revenueId: 'rev_' + receipt.receiptId, rail: 'x402', asset: 'USDC', network: X402_BASE_NETWORK,
    txHash, serviceId, buyer: payer, amountAtomic, amountUsdc, status: 'SETTLED',
    verifiedAt: now, jobId, receiptId: receipt.receiptId,
  };
  const committed = await store.commitX402Delivery({
    settlement,
    receipt,
    revenue,
    outbox: buildX402DeliveryOutbox({ settlement, receipt, revenue }),
    job: {
      jobId, accountId: 'x402_buyer_' + payer, serviceId, quoteId: 'x402_quote_' + settlementId,
      state: 'COMPLETED', financialState: 'CREDITS_SETTLED', input: { sha256: inputHash }, createdAt: now,
      updatedAt: now, completedAt: now, workerId: 'worker_x402_gateway',
    },
    result: {
      jobId, serviceId, state: 'COMPLETED', summary: { total: 1, healthy: passed ? 1 : 0, failed: passed ? 0 : 1 },
      results: [result], completedAt: now,
    },
  });
  if (committed) return deliveryResponse(receipt, result);

  const stored = await store.getX402Settlement(txHash);
  if (stored?.settlementId !== settlementId || stored.serviceId !== serviceId || !stored.receiptId) {
    await store.recordSecurityEvent('replaysBlocked');
    return response(409, { error: 'SETTLEMENT_ALREADY_USED' });
  }
  return replayDelivery(store, stored);
}
