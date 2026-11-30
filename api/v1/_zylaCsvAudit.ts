import { createHash, timingSafeEqual } from 'node:crypto';
import { executeCsvAuditWorker } from '../../src/agent-economy/workers/csvAuditWorker.js';
import { parseBody, RequestBodyTooLargeError, sendJson } from './_helper.js';
import { consumeZylaOriginQuota } from './_zylaQuota.js';

const MAX_REQUEST_BYTES = 600 * 1024;

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

export async function handleZylaCsvAudit(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' });
    return;
  }

  const secret = process.env.ZYLA_CSV_ORIGIN_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    sendJson(res, 503, { error: 'GATEWAY_UNAVAILABLE' });
    return;
  }

  const credential = req.headers['x-origin-key'];
  if (typeof credential !== 'string' || !timingSafeEqual(digest(secret), digest(credential))) {
    sendJson(res, 401, { error: 'UNAUTHORIZED' });
    return;
  }

  try {
    const quota = await consumeZylaOriginQuota(secret);
    if (!quota.allowed) {
      sendJson(res, 429, { error: 'RATE_LIMITED', retryAfterSeconds: quota.retryAfterSeconds }, {
        'Retry-After': String(quota.retryAfterSeconds),
      });
      return;
    }
  } catch {
    sendJson(res, 503, { error: 'QUOTA_UNAVAILABLE' });
    return;
  }

  let input: any;
  try {
    input = await parseBody(req, MAX_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      sendJson(res, 413, { error: 'PAYLOAD_TOO_LARGE', maxBytes: MAX_REQUEST_BYTES });
      return;
    }
    sendJson(res, 400, { error: 'INVALID_INPUT' });
    return;
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)
    || typeof input.csv !== 'string'
    || (input.hasHeader !== undefined && typeof input.hasHeader !== 'boolean')
    || (input.delimiter !== undefined && ![',', ';', '\t', '|'].includes(input.delimiter))) {
    sendJson(res, 400, { error: 'INVALID_INPUT' });
    return;
  }

  try {
    const result = executeCsvAuditWorker({
      csv: input.csv,
      delimiter: input.delimiter,
      hasHeader: input.hasHeader,
    });
    sendJson(res, 200, result);
  } catch {
    sendJson(res, 400, { error: 'INVALID_CSV' });
  }
}
