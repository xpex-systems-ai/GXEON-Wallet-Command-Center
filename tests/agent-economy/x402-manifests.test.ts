import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { X402_SERVICE_PATHS } from '../../src/agent-economy/x402/pricing.js';
import { describeX402Service } from '../../src/agent-economy/x402/discovery.js';
import { executeJsonValidateWorker } from '../../src/agent-economy/workers/jsonValidateWorker.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const path = '/x402/json-validate';
const serviceId = 'gxeon_json_validate_v1';
const endpoint = 'https://gxeon-wallet-command-center.vercel.app' + path;
const spec = read('public/openapi.json');
const declaration = read('public/.well-known/paycheck.json');

describe('GXEON x402 public contracts', () => {
  it('lists only routes accepting new payments', () => {
    expect(Object.values(X402_SERVICE_PATHS)).toEqual([path]);
    expect(Object.keys(spec.paths).filter(p => p.startsWith('/x402/'))).toEqual([path]);
    expect(read('public/.well-known/gxeon-agent.json').x402.capabilities).toEqual([path]);
    expect(read('public/.well-known/x402.json').resources).toEqual([endpoint]);
    expect(read('vercel.json').rewrites).toContainEqual({
      source: '/.well-known/x402', destination: '/.well-known/x402.json',
    });
  });

  it('runs the same example across Lumière, OpenAPI and the 402 challenge', () => {
    const example = describeX402Service(serviceId, endpoint)!.extensions.bazaar.info.input.body;
    expect(declaration.requests[path]).toEqual({ method: 'POST', body: example });
    expect(spec.paths[path].post.requestBody.content['application/json'].example).toEqual(example);
    const test = declaration.tests[path][0];
    expect(test.body).toEqual(example);
    const result = executeJsonValidateWorker(test.body);
    expect(result.valid).toBe(true);
    for (const check of test.expect) {
      expect({ result, serviceId }).toHaveProperty(check.path.slice(2), check.equals);
    }
    expect(executeJsonValidateWorker({ ...test.body, payload: { ready: 0 } }).valid).toBe(false);
  });
});
