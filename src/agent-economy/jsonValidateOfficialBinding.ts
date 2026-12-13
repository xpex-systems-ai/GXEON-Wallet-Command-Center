import { JSON_VALIDATE_PILOT_AMOUNT_ATOMIC } from './x402/pricing.js';

const OFFICIAL_REF = 'dujwusbdlsszfjbqifzo';
const OFFICIAL_ORIGIN = 'https://' + OFFICIAL_REF + '.supabase.co';

type BindingResult =
  | { databaseReady: true; paymentReady: false; binding: 'OFFICIAL_READ_ONLY' }
  | { databaseReady: false; paymentReady: false; binding: 'BLOCKED'; diagnostic: string };

function blocked(diagnostic: string): BindingResult {
  return { databaseReady: false, paymentReady: false, binding: 'BLOCKED', diagnostic };
}

/**
 * Read-only Production binding probe for the operator-approved existing project.
 * This deliberately does not construct the financial adapter or expose arbitrary RPCs.
 * Shared project credentials do NOT establish environment isolation.
 */
export async function probeOfficialJsonValidateBinding(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<BindingResult> {
  if (env.VERCEL_ENV !== 'production') return blocked('PRODUCTION_ONLY');
  if (env.JSON_VALIDATE_POSTGRES_PAYMENT_PILOT !== 'false') return blocked('PILOT_MUST_BE_DISABLED');
  if (env.JSON_VALIDATE_PRODUCTION_PROJECT_REF !== OFFICIAL_REF) return blocked('PROJECT_NOT_APPROVED');
  const url = env.JSON_VALIDATE_SUPABASE_URL;
  if (url !== OFFICIAL_ORIGIN && url !== OFFICIAL_ORIGIN + '/') return blocked('PROJECT_URL_MISMATCH');
  const key = env.JSON_VALIDATE_SUPABASE_SECRET_KEY;
  if (!key?.startsWith('sb_secret_') || key.length <= 'sb_secret_'.length) return blocked('SERVER_CREDENTIAL_MISSING');
  try {
    const response = await fetchImpl(OFFICIAL_ORIGIN + '/rest/v1/rpc/json_validate_runtime_health', {
      method: 'POST',
      headers: { apikey: key, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return blocked(response.status === 401 || response.status === 403 ? 'RPC_AUTH_FAILED' : 'RPC_UNAVAILABLE');
    const health = await response.json();
    if (health?.database !== 'postgresql' || health.schemaVersion !== '20261211183000' ||
        health.pilotAmountAtomic !== JSON_VALIDATE_PILOT_AMOUNT_ATOMIC ||
        health.runtimeAvailable !== true || health.reservationAvailable !== true || health.rlsEnabled !== true) {
      return blocked('SCHEMA_NOT_READY');
    }
    return { databaseReady: true, paymentReady: false, binding: 'OFFICIAL_READ_ONLY' };
  } catch {
    return blocked('RPC_UNAVAILABLE');
  }
}
