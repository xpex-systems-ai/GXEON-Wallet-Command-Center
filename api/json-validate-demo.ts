import { createHash } from 'node:crypto';
import { executeJsonValidateWorker, type JsonValidateInput } from '../src/agent-economy/workers/jsonValidateWorker.js';
import { sendJson } from './v1/_helper.js';

// Fixed synthetic fixtures only. No user data, credentials, database, or payment.
export default function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.VERCEL_ENV !== 'preview') {
    return sendJson(res, 404, { error: 'ENDPOINT_NOT_FOUND' });
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }
  const fixtures: { id: string; input: JsonValidateInput; expected: boolean }[] = [
    { id: 'valid-json', input: { payload: '{"id":1}' }, expected: true },
    { id: 'invalid-syntax', input: { payload: '{"id":' }, expected: false },
    { id: 'required-field', input: { payload: {}, schema: { type: 'object', required: ['id'] } }, expected: false },
    { id: 'property-type', input: { payload: { id: '1' }, schema: { properties: { id: { type: 'number' } } } }, expected: false },
    { id: 'valid-schema', input: { payload: { id: 1 }, schema: { type: 'object', required: ['id'], properties: { id: { type: 'number' } } } }, expected: true },
  ];
  const cases = fixtures.map(({ id, input, expected }) => {
    const result = executeJsonValidateWorker(input);
    return { id, input, expected, result, passed: result.valid === expected };
  });
  const passed = cases.every(c => c.passed);
  const evidence = { schemaVersion: 1, mode: 'SYNTHETIC_NON_FINANCIAL', serviceId: 'gxeon_json_validate_v1', cases, passed };
  return sendJson(res, passed ? 200 : 500, {
    ...evidence,
    evidenceHash: createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),
    paymentExecuted: false,
  });
}
