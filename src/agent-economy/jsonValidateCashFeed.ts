import { createHash, timingSafeEqual } from 'node:crypto';
import { JsonValidatePostgresAdapter } from './jsonValidatePostgres.js';
import { sendJson } from '../../api/v1/_helper.js';

function digest(s: string): Buffer { return createHash('sha256').update(s).digest(); }

// Private, read-only handoff; never records a payment, claims acceptance, or
// grants a buyer access to the ledger. No fallback to CRON_SECRET or public auth.
export async function handleJsonValidateCashFeed(req: any, res: any, url: URL) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }
  const key = process.env.JSON_VALIDATE_CASH_EVIDENCE_TOKEN;
  const auth = req.headers?.authorization ?? req.headers?.Authorization;
  if (!key || key.length < 32 || typeof auth !== 'string' ||
      !timingSafeEqual(digest(auth), digest('Bearer ' + key))) {
    return sendJson(res, 401, { error: 'UNAUTHORIZED' });
  }
  const limits = url.searchParams.getAll('limit');
  const cursors = url.searchParams.getAll('after');
  const rawLimit = limits[0] ?? '50';
  const after = cursors[0] ?? '';
  if (limits.length > 1 || cursors.length > 1 || !/^[1-9][0-9]{0,2}$/.test(rawLimit) ||
      Number(rawLimit) > 100 || after.length > 256 || !/^[a-zA-Z0-9:_-]*$/.test(after)) {
    return sendJson(res, 400, { error: 'INVALID_PAGINATION' });
  }
  try {
    const postgres = new JsonValidatePostgresAdapter();
    await postgres.health();
    const page = await postgres.cashEvidence(Number(rawLimit), after);
    // Missing or malformed evidence is an outage, never an empty success.
    if (page?.serviceId !== 'gxeon_json_validate_v1' ||
        page.source !== 'json_validate_postgresql' ||
        page.cashEngineAcceptance !== 'NOT_VERIFIED' ||
        !Array.isArray(page.records) ||
        page.records.length > Number(rawLimit) ||
        !(page.nextCursor === null || typeof page.nextCursor === 'string')) {
      throw new Error('INVALID_EVIDENCE_PAGE');
    }
    return sendJson(res, 200, {
      ...page,
      reconciliation: 'PENDING_INDEPENDENT_ACCEPTANCE',
    });
  } catch {
    return sendJson(res, 503, { error: 'EVIDENCE_SOURCE_UNAVAILABLE' }, { 'Retry-After': '5' });
  }
}
