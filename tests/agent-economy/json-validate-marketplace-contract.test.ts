import { describe, expect, it } from 'vitest';
import { describeX402Service } from '../../src/agent-economy/x402/discovery.js';
import { executeJsonValidateWorker, type JsonValidateInput } from '../../src/agent-economy/workers/jsonValidateWorker.js';
import { X402_SERVICE_PATHS, getX402Price, getJsonValidatePilotPrice } from '../../src/agent-economy/x402/pricing.js';

describe('Genesis 016 marketplace discovery contract (synthetic, non-financial)', () => {
  const id = 'gxeon_json_validate_v1';
  const resource = 'https://gxeon-wallet-command-center.vercel.app/x402/json-validate';
  it('declares the canonical public route and x402 Bazaar POST example', () => {
    const declaration = describeX402Service(id, resource);
    if (!declaration) throw new Error('Missing discovery declaration');
    expect(declaration.resource.url).toBe(resource);
    expect(declaration.resource.mimeType).toBe('application/json');
    expect(declaration.extensions.bazaar.info.input).toMatchObject({ type: 'http', method: 'POST', bodyType: 'json' });
    const example = declaration.extensions.bazaar.info.input.body as unknown as JsonValidateInput;
    const actual = executeJsonValidateWorker(example);
    expect(actual.valid).toBe(true);
    expect(declaration.extensions.bazaar.info.output.example).toEqual({ status: 'SUCCESS', serviceId: id, result: actual });
    expect(declaration.extensions.bazaar.schema.properties.input.properties.body).toMatchObject({ type: 'object', required: ['payload'] });
  });
  it('keeps legacy public pricing distinct from the restricted PostgreSQL pilot', () => {
    expect(X402_SERVICE_PATHS[id]).toBe('/x402/json-validate');
    expect(Object.values(X402_SERVICE_PATHS)).not.toContain('/x402/json-validate-pilot');
    expect(Object.values(X402_SERVICE_PATHS)).not.toContain('/x402/csv-audit');
    expect(getX402Price(id).amountAtomic).toBe('10000');
    expect(getJsonValidatePilotPrice().amountAtomic).toBe('1000');
  });
});
