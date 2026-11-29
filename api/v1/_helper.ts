import { GxeonErrorResponse, GxeonErrorCode } from '../../src/agent-economy/types.js';

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super('Request body exceeds the configured byte limit');
    this.name = 'RequestBodyTooLargeError';
  }
}

export function sendJson(res: any, statusCode: number, data: unknown, headers?: Record<string, string>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(data));
}

export function sendError(
  res: any,
  statusCode: number,
  code: GxeonErrorCode,
  message: string,
  details?: unknown
): void {
  const payload: GxeonErrorResponse = {
    error: {
      code,
      message,
      requestId: `req_${Date.now()}`,
      details,
    },
  };
  sendJson(res, statusCode, payload);
}

/**
 * Parse a request body with an optional hard byte ceiling.
 * The limit is enforced before JSON parsing and while streaming, not after buffering.
 */
export async function parseBody(req: any, maxBytes?: number): Promise<any> {
  const assertWithinLimit = (size: number) => {
    if (maxBytes !== undefined && size > maxBytes) {
      throw new RequestBodyTooLargeError();
    }
  };

  const contentLength = Number(req.headers?.['content-length']);
  if (maxBytes !== undefined && Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new RequestBodyTooLargeError();
  }

  if (req.body && typeof req.body === 'object') {
    assertWithinLimit(Buffer.byteLength(JSON.stringify(req.body)));
    return req.body;
  }
  if (typeof req.body === 'string') {
    assertWithinLimit(Buffer.byteLength(req.body));
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let rejected = false;

    req.on('data', (chunk: Buffer | string) => {
      if (rejected) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;
      if (maxBytes !== undefined && totalBytes > maxBytes) {
        rejected = true;
        chunks.length = 0;
        reject(new RequestBodyTooLargeError());
        // Drain the remaining request without retaining it in memory.
        req.resume?.();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (rejected) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve(null);
      }
    });
    req.on('error', (error: Error) => {
      if (!rejected) reject(error);
    });
  });
}
