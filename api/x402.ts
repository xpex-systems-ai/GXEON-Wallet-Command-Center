import { handleX402CapabilityExecution } from '../src/agent-economy/x402/middleware.js';
import { JsonValidatePostgresAdapter, type X402ExecutionStore } from '../src/agent-economy/jsonValidatePostgres.js';
import { probeOfficialJsonValidateBinding } from '../src/agent-economy/jsonValidateOfficialBinding.js';
import { createJsonValidateFencedStore } from '../src/agent-economy/jsonValidateNonceFence.js';
import { handleJsonValidateCashFeed } from '../src/agent-economy/jsonValidateCashFeed.js';
import { getAgentEconomyStore } from '../src/agent-economy/store.js';
import { isAddress } from 'viem';
import { X402_SERVICE_PATHS, getJsonValidatePilotPrice } from '../src/agent-economy/x402/pricing.js';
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
  const isJsonValidate = path === X402_SERVICE_PATHS.gxeon_json_validate_v1;
  const isolatedPreview = process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'feat/json-validate-postgres-migration-blueprint';
  // Operator-approved official project: only a non-financial health probe.
  // The financial adapter's separate-project guard remains unchanged.
  if (process.env.VERCEL_ENV === 'production' && isJsonValidate &&
      req.method === 'GET' && requestUrl.searchParams.get('health') === '1') {
    const binding = await probeOfficialJsonValidateBinding();
    sendJson(res, binding.databaseReady ? 200 : 503, binding);
    return;
  }
  if (path === '/x402/json-validate-cash-evidence') {
    if (process.env.VERCEL_ENV !== 'production' && !isolatedPreview) {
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
  if (isolatedPreview && !isJsonValidate) {
    sendJson(res, 503, { error: 'JSON_VALIDATE_PILOT_SCOPE_ONLY' });
    return;
  }
  if (isolatedPreview && isJsonValidate) {
    // Never settle a real payment through the legacy store in this migration Preview.
    if (req.method === 'GET' && requestUrl.searchParams.get('health') === '1') {
      try {
        const health = await new JsonValidatePostgresAdapter().health();
        const pilotEnabled = process.env.JSON_VALIDATE_POSTGRES_PAYMENT_PILOT === 'true';
        const readiness = await getX402Readiness();
        const price = getJsonValidatePilotPrice();
        sendJson(res, 200, {
          ...health,
          databaseReady: true,
          paymentReady: false,
          paymentRuntime: !pilotEnabled ? 'BLOCKED_PENDING_COMMERCIAL_ACCEPTANCE' : !readiness.enabled ? 'BLOCKED_PAYMENT_PREREQUISITES' : 'BLOCKED_PREVIEW_NO_REAL_SETTLEMENT',
          paymentPrerequisite: readiness.enabled ? 'READY' : readiness.error,
          network: 'eip155:8453',
          currency: 'USDC',
          amountAtomic: price.amountAtomic,
          amountUsdc: price.amountUsdc,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const status = /^JSON_VALIDATE_POSTGRES_RPC_JSON_VALIDATE_RUNTIME_HEALTH_FAILED_(\d{3})$/.exec(message)?.[1];
        const diagnostic = status === '404' ? 'RPC_NOT_FOUND' : status === '401' || status === '403' ? 'RPC_AUTH_FAILED' : status ? 'RPC_HTTP_ERROR' : message === 'JSON_VALIDATE_POSTGRES_SCHEMA_NOT_READY' ? 'SCHEMA_INCOMPLETE' : message === 'JSON_VALIDATE_POSTGRES_NOT_CONFIGURED' ? 'CONFIG_MISSING' : 'CONNECTION_OR_CONFIG_ERROR';
        sendJson(res, 503, { error: 'JSON_VALIDATE_POSTGRES_NOT_READY', diagnostic, paymentRuntime: 'BLOCKED' });
      }
      return;
    }
    if (req.method === 'POST') {
      // This branch is a migration sandbox. Only the bounded, buyer-restricted
      // production pilot may settle external funds, even if a Preview flag is misconfigured.
      sendJson(res, 503, { error: 'JSON_VALIDATE_PAYMENT_RUNTIME_NOT_READY', message: 'Real payments are disabled in this migration Preview.' });
      return;
    }
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method Not Allowed. x402 endpoints require POST.' });
    return;
  }

  const service = isProductionPilot ? ['gxeon_json_validate_v1', path] : Object.entries(X402_SERVICE_PATHS).find(([, route]) => route === path);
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
    sendJson(res, 503, { error: 'PAYMENT_OR_DELIVERY_UNAVAILABLE', message: 'Retry the original request.' }, { 'Retry-After': '5' });
  }
}
