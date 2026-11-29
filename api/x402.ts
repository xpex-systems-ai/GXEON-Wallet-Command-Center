import { handleX402CapabilityExecution } from '../src/agent-economy/x402/middleware.js';
import { X402_SERVICE_PATHS } from '../src/agent-economy/x402/pricing.js';
import { sendJson } from './v1/_helper.js';

const ORIGIN = 'https://gxeon-wallet-command-center.vercel.app';
const MAX_BODY_BYTES = 256 * 1024;

export const config = { api: { bodyParser: false } };

class RequestBodyError extends Error {
  constructor(public statusCode: 400 | 413, message: string) {
    super(message);
  }
}

async function readLimitedJsonBody(req: any): Promise<unknown> {
  const contentLengthHeader = req.headers?.['content-length'];
  const contentLength = Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader;
  if (typeof contentLength === 'string' && /^\d+$/.test(contentLength) && Number(contentLength) > MAX_BODY_BYTES) {
    req.resume?.();
    throw new RequestBodyError(413, 'Request body exceeds the 256 KiB limit.');
  }

  if (req.body !== undefined && req.body !== null) {
    const serialized = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) {
      throw new RequestBodyError(413, 'Request body exceeds the 256 KiB limit.');
    }
    try {
      return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch {
      throw new RequestBodyError(400, 'Request body must contain valid JSON.');
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let tooLarge = false;

    req.on('data', (chunk: unknown) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as any);
      receivedBytes += buffer.length;
      if (receivedBytes > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(buffer);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new RequestBodyError(413, 'Request body exceeds the 256 KiB limit.'));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new RequestBodyError(400, 'Request body must contain valid JSON.'));
      }
    });
    req.on('error', (error: unknown) => reject(error));
  });
}

function sendProblem(res: any, status: 400 | 413, detail: string) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/problem+json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    type: 'about:blank',
    title: status === 413 ? 'Payload Too Large' : 'Bad Request',
    status,
    detail,
  }));
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method Not Allowed. x402 endpoints require POST.' });
    return;
  }

  const url = new URL(req.url, ORIGIN);
  const suffix = url.searchParams.get('path');
  const path = suffix ? '/x402/' + suffix : url.pathname;
  const service = Object.entries(X402_SERVICE_PATHS).find(([, route]) => route === path);
  if (!service) {
    sendJson(res, 404, { error: 'ENDPOINT_NOT_FOUND', availableEndpoints: Object.values(X402_SERVICE_PATHS) });
    return;
  }

  let input: unknown;
  try {
    input = await readLimitedJsonBody(req);
  } catch (cause) {
    if (cause instanceof RequestBodyError) {
      sendProblem(res, cause.statusCode, cause.message);
      return;
    }
    sendProblem(res, 400, 'Request body could not be read.');
    return;
  }

  try {
    const result = await handleX402CapabilityExecution({
      serviceId: service[0],
      input,
      headers: req.headers,
      resourceUrl: ORIGIN + path,
    });
    sendJson(res, result.statusCode, result.body, result.headers);
  } catch {
    sendJson(res, 503, { error: 'PAYMENT_OR_DELIVERY_UNAVAILABLE', message: 'Retry the original request.' }, { 'Retry-After': '5' });
  }
}
