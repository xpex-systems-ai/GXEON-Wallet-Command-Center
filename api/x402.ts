import { handleJsonValidateDemo } from '../src/agent-economy/jsonValidateDemo.js';
import { handleX402CapabilityExecution } from '../src/agent-economy/x402/middleware.js';
import { JsonValidatePostgresAdapter, type X402ExecutionStore } from '../src/agent-economy/jsonValidatePostgres.js';
import { probeOfficialJsonValidateBinding } from '../src/agent-economy/jsonValidateOfficialBinding.js';
import { createJsonValidateFencedStore } from '../src/agent-economy/jsonValidateNonceFence.js';
import { handleJsonValidateCashFeed } from '../src/agent-economy/jsonValidateCashFeed.js';
import { getAgentEconomyStore } from '../src/agent-economy/store.js';
import { isAddress } from 'viem';
import { X402_SERVICE_PATHS, X402_RECOVERY_PATHS, getJsonValidatePilotPrice } from '../src/agent-economy/x402/pricing.js';
import { getX402Readiness } from '../src/agent-economy/x402/readiness.js';
import { parseBody, sendJson } from './v1/_helper.js';

const ORIGIN = 'https://gxeon-wallet-command-center.vercel.app';

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  const requestUrl = new URL(req.url, ORIGIN);
  // Resolve the resource once. A conflicting rewrite/query must never pass
  // the JSON-only payment gate and then dispatch another paid capability.
  const suffixes = requestUrl.searchParams.getAll('path');
  const suffix = suffixes[0];
  const directPath = requestUrl.pathname.startsWith('/x402/') ? requestUrl.pathname : null;
  const rewrittenPath = suffix ? '/x402/' + suffix : null;
  if (suffixes.length > 1 || (suffix !== undefined && !/^[a-z0-9-]+$/.test(suffix)) ||
      (directPath && rewrittenPath && directPath !== rewrittenPath)) {
    sendJson(res, 400, { error: 'AMBIGUOUS_RESOURCE_PATH' });
    return;
  }
  const path = rewrittenPath ?? requestUrl.pathname;
  if (path === '/x402/json-validate-demo') return handleJsonValidateDemo(req, res);
  const isJsonValidate = path === X402_SERVICE_PATHS.gxeon_json_validate_v1;
  // Operator-approved official project: only a non-financial health probe.
  // The financial adapter's separate-project guard remains unchanged.
  if (process.env.VERCEL_ENV === 'production' && isJsonValidate &&
      req.method === 'GET' && requestUrl.searchParams.get('health') === '1') {
    const binding = await probeOfficialJsonValidateBinding();
    sendJson(res, binding.databaseReady ? 200 : 503, binding);
    return;
  }
  if (path === '/x402/json-validate-cash-evidence') {
    if (process.env.VERCEL_ENV !== 'production') {
      sendJson(res, 404, { error: 'ENDPOINT_NOT_FOUND' });
      return;
    }
    return handleJsonValidateCashFeed(req, res, requestUrl);
  }
  let executionStore: X402ExecutionStore | undefined;
  let pilotBuyer: string | undefined;
  const isProductionPilot = path === '/x402/json-validate-pilot';
  const resourceOrigin = ORIGIN;
  if (isProductionPilot) {
    if (process.env.VERCEL_ENV !== 'production' || process.env.JSON_VALIDATE_POSTGRES_PAYMENT_PILOT !== 'true') {
      sendJson(res, 503, { error: 'CONTROLLED_PILOT_DISABLED' });
      return;
    }
    // Do not accept new funds if the independent consumer cannot even
    // authenticate to the evidence export. This is necessary, not sufficient,
    // for Cash Engine acceptance.
    if ((process.env.JSON_VALIDATE_CASH_EVIDENCE_TOKEN?.trim().length ?? 0) < 32) {
      sendJson(res, 503, { error: 'CONTROLLED_PILOT_EVIDENCE_NOT_CONFIGURED' });
      return;
    }
    try {
      const postgres = new JsonValidatePostgresAdapter({ commercialPilot: true });
      await postgres.health();
      const capacity = await postgres.pilotHealth();
      const readiness = await getX402Readiness();
      const buyer = process.env.JSON_VALIDATE_PILOT_BUYER_ADDRESS?.trim() ?? '';
      if (!readiness.enabled || !isAddress(buyer) || buyer.toLowerCase() === readiness.payTo.toLowerCase()) {
        sendJson(res, 503, { error: 'CONTROLLED_PILOT_PREREQUISITES' });
        return;
      }
      // Verify evidence RPC and global nonce index availability before quoting.
      await postgres.cashEvidence(1);
      const globalNonce = getAgentEconomyStore();
      await globalNonce.getX402PaymentIntent('json_validate_pilot_readiness_probe');
      if (req.method === 'GET' && requestUrl.searchParams.get('health') === '1') {
        sendJson(res, 200, { databaseReady: true, paymentReady: capacity.remaining > 0, capacity, ...getJsonValidatePilotPrice(), network: 'eip155:8453', cashEngineAcceptance: 'NOT_VERIFIED' });
        return;
      }
      const signed = Object.entries(req.headers ?? {}).some(([k,v]) => k.toLowerCase() === 'payment-signature' && typeof v === 'string');
      if (!signed && capacity.remaining <= 0) {
        sendJson(res, 503, { error: 'CONTROLLED_PILOT_LIMIT_REACHED' });
        return;
      }
      executionStore = createJsonValidateFencedStore(postgres, globalNonce);
      pilotBuyer = buyer;
    } catch {
      sendJson(res, 503, { error: 'CONTROLLED_PILOT_UNAVAILABLE' });
      return;
    }
  }
  if (process.env.VERCEL_ENV === 'preview' && !isJsonValidate) {
    sendJson(res, 503, { error: 'JSON_VALIDATE_PILOT_SCOPE_ONLY' });
    return;
  }
  if (process.env.VERCEL_ENV === 'preview' && isJsonValidate) {
    // All deployed Previews are non-financial. No official database or Treasury
    // access, even when an old Preview credential is still configured.
    if (req.method === 'GET' && requestUrl.searchParams.get('health') === '1') {
      sendJson(res, 503, {
        databaseReady: false,
        paymentReady: false,
        binding: 'PREVIEW_OFFLINE',
        diagnostic: 'OFFICIAL_DATABASE_ACCESS_DISABLED',
      });
      return;
    }
    if (req.method === 'POST') {
      sendJson(res, 503, { error: 'JSON_VALIDATE_PAYMENT_RUNTIME_NOT_READY', message: 'Real payments are disabled in Preview.' });
      return;
    }
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method Not Allowed. x402 endpoints require POST.' });
    return;
  }

  const service = isProductionPilot ? ['gxeon_json_validate_v1', path] : Object.entries({ ...X402_SERVICE_PATHS, ...X402_RECOVERY_PATHS }).find(([, route]) => route === path);
  if (!service) {
    sendJson(res, 404, { error: 'ENDPOINT_NOT_FOUND', availableEndpoints: Object.values(X402_SERVICE_PATHS) });
    return;
  }

  try {
    const result = await handleX402CapabilityExecution({
      serviceId: service[0],
      input: await parseBody(req),
      headers: req.headers,
      resourceUrl: resourceOrigin + path,
      ...(executionStore ? { executionStore } : {}),
      ...(pilotBuyer ? { pilotBuyer } : {}),
    });
    sendJson(res, result.statusCode, result.body, result.headers);
  } catch {
    sendJson(res, 503, { error: 'PAYMENT_OR_DELIVERY_UNAVAILABLE', message: 'Retry with the identical body and payment signature. Do not pay again.', retry: { method: 'POST', reuseRequestBody: true, reusePaymentSignature: true } }, { 'Retry-After': '5' });
  }
}
