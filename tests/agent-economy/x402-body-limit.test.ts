import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import handler from '../../api/x402.js';

function createResponse() {
  const headers: Record<string, string> = {};
  return {
    statusCode: 200,
    headers,
    body: undefined as unknown,
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
    end(value?: string) { this.body = value ? JSON.parse(value) : undefined; },
  };
}

function createRequest(headers: Record<string, string> = {}) {
  const request = new EventEmitter() as EventEmitter & {
    method: string;
    url: string;
    headers: Record<string, string>;
    resume?: () => void;
  };
  request.method = 'POST';
  request.url = '/x402/json-validate';
  request.headers = headers;
  return request;
}

describe('GXEON x402 request body boundary', () => {
  it('rejects an oversized Content-Length before parsing the body', async () => {
    const req = createRequest({ 'content-length': String(256 * 1024 + 1) });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(413);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({ status: 413, title: 'Payload Too Large' });
  });

  it('counts streamed bytes and rejects the body before concatenating an oversized payload', async () => {
    const req = createRequest();
    const res = createResponse();
    const pending = handler(req, res);

    req.emit('data', Buffer.alloc(256 * 1024));
    req.emit('data', Buffer.from([0x20]));
    req.emit('end');
    await pending;

    expect(res.statusCode).toBe(413);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({ status: 413, title: 'Payload Too Large' });
  });

  it('returns an RFC 9457 problem for malformed JSON', async () => {
    const req = createRequest();
    const res = createResponse();
    const pending = handler(req, res);

    req.emit('data', Buffer.from('{not-json}', 'utf8'));
    req.emit('end');
    await pending;

    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({ status: 400, title: 'Bad Request' });
  });
});
